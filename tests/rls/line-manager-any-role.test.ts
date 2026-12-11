/**
 * Slice U.5: a line manager of any manager role (owner decision, option A, 1 Dec 2026).
 * - An owner, hr, finance and ops_manager membership, each named as the line manager of one
 *   worker, read exactly that worker through public.my_reportees: never another worker of the
 *   company, never another company's.
 * - Each decides leave step 1 for their reportee, and only for them. With a line manager named,
 *   the old fallback (an owner, admin or ops_manager for a worker with no line manager) no longer
 *   applies, as for a line_manager login.
 * - The two-person rules hold: nobody decides their own leave or days (a finance line manager on
 *   payroll with a worker record of their own), and step 2 stays with owner, admin and hr.
 * - My team's reads open to them for their reportees only (leave list, team shifts, timesheet
 *   days, queries); a manager role nobody reports to is refused exactly as before.
 * - An existing line_manager login reads and decides as before.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Database } from "@/types/db";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
  liveClaims,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];
type Manager = "owner" | "hr" | "finance" | "ops" | "lm";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"hr" | "finance" | "ops" | "lm" | "idleFinance" | "admin", TestUser>;
const membership = {} as Record<Manager, string>;
/** Each manager's one reportee, plus the bystanders. */
const W = {} as Record<Manager | "financeOwn" | "nobody" | "elsewhere", string>;
let counter = 0;
let annual: string;
let today: string;
let start: string;
let sameYear = true;

async function addMember(user: TestUser, role: Role, orgId = owner.orgId, workerId?: string) {
  const { data, error } = await admin
    .from("memberships")
    .insert({ organisation_id: orgId, user_id: user.id, role, worker_id: workerId ?? null })
    .select("id")
    .single();
  expect(error).toBeNull();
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
      staff_id: `LMA-${String(counter).padStart(4, "0")}-${randomUUID().slice(0, 4)}`,
      first_name: "Ada",
      last_name: `Line ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...extra,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

/** A one-day annual leave request at step 1, written as the database owner. */
async function pendingLeave(workerId: string, offset = 0): Promise<string> {
  const day = plus(start, offset);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.leave_requests
       (organisation_id, worker_id, leave_type_id, leave_year, start_date, end_date, days, reason)
     values ($1, $2, $3, $4, $5, $5, 1, 'Family visit')
     returning id`,
    [owner.orgId, workerId, annual, Number(day.slice(0, 4)), day],
  );
  return rows[0]!.id;
}

function plus(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function decideStep1(client: Client, requestId: string) {
  return client.rpc("decide_leave_line_manager", {
    p_organisation_id: owner.orgId,
    p_request_id: requestId,
    p_decision: "approved",
  });
}

function decideStep2(client: Client, requestId: string) {
  return client.rpc("decide_leave_hr", {
    p_organisation_id: owner.orgId,
    p_request_id: requestId,
    p_decision: "approved",
  });
}

async function reporteeIds(client: Client, orgId = owner.orgId): Promise<string[]> {
  const { data, error } = await client.rpc("my_reportees", { p_organisation_id: orgId });
  expect(error).toBeNull();
  return (data ?? []).map((r) => r.id).sort();
}

/** Runs a private helper as `userId` with a trusted session, inside a rolled-back transaction. */
async function asUser<T>(userId: string, sql: string, params: unknown[]): Promise<T> {
  await db.query("begin");
  try {
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      await liveClaims(db, { sub: userId, role: "authenticated", amr: [{ method: "otp" }] }),
    ]);
    const { rows } = await db.query(sql, params);
    return rows[0]!.v as T;
  } finally {
    await db.query("rollback");
  }
}

function clientOf(who: Manager): Client {
  return who === "owner" ? owner.client : staff[who].client;
}

function userOf(who: Manager): string {
  return who === "owner" ? owner.id : staff[who].id;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("lma-owner", "Any Role Line Managers Ltd");
  other = await createTenantUser("lma-other", "Any Role Elsewhere Ltd");
  staff.hr = await createTestUser("lma-hr");
  staff.finance = await createTestUser("lma-finance");
  staff.ops = await createTestUser("lma-ops");
  staff.lm = await createTestUser("lma-lm");
  staff.idleFinance = await createTestUser("lma-idle-finance");
  staff.admin = await createTestUser("lma-admin");

  const own = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("user_id", owner.id)
    .single();
  expect(own.error).toBeNull();
  membership.owner = own.data!.id;
  membership.hr = await addMember(staff.hr, "hr");
  membership.ops = await addMember(staff.ops, "ops_manager");
  membership.lm = await addMember(staff.lm, "line_manager");
  await addMember(staff.idleFinance, "finance");
  await addMember(staff.admin, "admin");
  // Finance is on payroll: a worker record of their own, which their reportee points at.
  W.financeOwn = await addWorker();
  membership.finance = await addMember(staff.finance, "finance", owner.orgId, W.financeOwn);

  W.owner = await addWorker({ line_manager_membership_id: membership.owner });
  W.hr = await addWorker({ line_manager_membership_id: membership.hr });
  W.ops = await addWorker({ line_manager_membership_id: membership.ops });
  W.finance = await addWorker({ line_manager_worker_id: W.financeOwn });
  W.lm = await addWorker({ line_manager_membership_id: membership.lm });
  // Finance's own record reports to the line_manager login.
  const moved = await admin
    .from("workers")
    .update({ line_manager_membership_id: membership.lm })
    .eq("id", W.financeOwn);
  expect(moved.error).toBeNull();
  W.nobody = await addWorker();
  // Another company: its owner manages its worker.
  const otherOwner = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", other.orgId)
    .eq("user_id", other.id)
    .single();
  W.elsewhere = await addWorker({ line_manager_membership_id: otherOwner.data!.id }, other.orgId);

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
  annual = type.data!.id;
  const { rows } = await db.query<{ today: string }>(
    "select private.org_today($1)::text as today",
    [owner.orgId],
  );
  today = rows[0]!.today;
  // Next Monday, then the days after it: working days for the default week.
  const d = new Date(`${today}T00:00:00Z`);
  const dow = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  start = plus(today, 8 - dow);
  sameYear = plus(start, 6).slice(0, 4) === today.slice(0, 4);
});

afterAll(async () => {
  await db?.end();
});

describe("my_reportees for every manager role", () => {
  it("gives each manager exactly their own reportee", async () => {
    for (const who of ["owner", "hr", "finance", "ops", "lm"] as const) {
      const extra = who === "lm" ? [W.financeOwn] : [];
      expect(await reporteeIds(clientOf(who)), who).toEqual([W[who], ...extra].sort());
    }
  });

  it("never gives another company's workers, nor ours to another company", async () => {
    for (const who of ["owner", "hr", "finance", "ops"] as const) {
      expect(await reporteeIds(clientOf(who), other.orgId), who).toEqual([]);
    }
    expect(await reporteeIds(other.client, other.orgId)).toEqual([W.elsewhere]);
    expect(await reporteeIds(other.client)).toEqual([]);
  });

  it("gives a manager nobody reports to no one", async () => {
    expect(await reporteeIds(staff.idleFinance.client)).toEqual([]);
    expect(await reporteeIds(staff.admin.client)).toEqual([]);
  });
});

describe("leave step 1", () => {
  it("each manager decides their own reportee's step 1", async () => {
    if (!sameYear) return;
    for (const who of ["owner", "hr", "finance", "ops"] as const) {
      const id = await pendingLeave(W[who]);
      const { data, error } = await decideStep1(clientOf(who), id);
      expect(error, who).toBeNull();
      expect((data as { status: string }).status, who).toBe("pending_hr");
      const decision = await admin
        .from("leave_decisions")
        .select("step, actor")
        .eq("request_id", id)
        .single();
      expect(decision.data).toEqual({ step: "line_manager", actor: userOf(who) });
    }
  });

  it("refuses another manager's reportee, and the old fallback once a line manager is named", async () => {
    if (!sameYear) return;
    const hrs = await pendingLeave(W.hr, 1);
    // The finance line manager isn't hr's reportee's line manager.
    expect((await decideStep1(staff.finance.client, hrs)).error?.code).toBe("42501");
    // ops_manager and admin decided step 1 only for a worker with no line manager.
    expect((await decideStep1(staff.ops.client, hrs)).error?.code).toBe("42501");
    expect((await decideStep1(staff.admin.client, hrs)).error?.code).toBe("42501");
    const owners = await pendingLeave(W.owner, 1);
    expect((await decideStep1(staff.ops.client, owners)).error?.code).toBe("42501");
    expect((await decideStep1(staff.admin.client, owners)).error?.code).toBe("42501");
    // A worker with no line manager still falls to an owner, admin or ops_manager.
    const nobodys = await pendingLeave(W.nobody, 1);
    expect((await decideStep1(staff.admin.client, nobodys)).error).toBeNull();
  });

  it("lists step 1 as decidable only for the caller's reportees", async () => {
    if (!sameYear) return;
    const { data, error } = await staff.finance.client.rpc("leave_request_list", {
      p_organisation_id: owner.orgId,
    });
    expect(error).toBeNull();
    expect(new Set(data!.map((r) => r.worker_id))).toEqual(new Set([W.finance]));
    // An ops_manager line manager reads every request's dates, but the reason only on their
    // reportee's.
    const ops = await staff.ops.client.rpc("leave_request_list", {
      p_organisation_id: owner.orgId,
    });
    expect(ops.error).toBeNull();
    const mine = ops.data!.filter((r) => r.worker_id === W.ops);
    const notMine = ops.data!.filter((r) => r.worker_id === W.hr);
    expect(mine.length).toBeGreaterThan(0);
    expect(notMine.length).toBeGreaterThan(0);
    expect(mine.every((r) => r.reason === "Family visit")).toBe(true);
    expect(notMine.every((r) => r.reason === null)).toBe(true);
    // A finance user nobody reports to is refused, as before.
    const idle = await staff.idleFinance.client.rpc("leave_request_list", {
      p_organisation_id: owner.orgId,
    });
    expect(idle.error?.code).toBe("42501");
  });
});

describe("the two-person rules", () => {
  it("never lets a line manager decide their own leave", async () => {
    if (!sameYear) return;
    // Finance's own request (their worker record reports to the line_manager login).
    const id = await pendingLeave(W.financeOwn, 2);
    const own = await decideStep1(staff.finance.client, id);
    expect(own.error?.code).toBe("MLLQ6");
    expect((await decideStep1(staff.lm.client, id)).error).toBeNull();
    // Step 2 is HR's, never finance's, and never the worker's own.
    expect((await decideStep2(staff.finance.client, id)).error?.code).toBe("MLLQ6");
    expect((await decideStep2(staff.lm.client, id)).error?.code).toBe("42501");
  });

  it("keeps step 2 with owner, admin and hr", async () => {
    if (!sameYear) return;
    const id = await pendingLeave(W.ops, 3);
    expect((await decideStep1(staff.ops.client, id)).error).toBeNull();
    expect((await decideStep2(staff.ops.client, id)).error?.code).toBe("42501");
    const fin = await pendingLeave(W.finance, 3);
    expect((await decideStep1(staff.finance.client, fin)).error).toBeNull();
    expect((await decideStep2(staff.finance.client, fin)).error?.code).toBe("42501");
  });

  it("lets an hr line manager decide step 2 after step 1, as an owner may today", async () => {
    if (!sameYear) return;
    // Nothing refuses one person deciding both steps when they hold both rights: today an owner
    // decides step 1 for a worker with no line manager and then step 2. An hr line manager is
    // the same (flagged in the PR for the owner).
    const id = await pendingLeave(W.hr, 4);
    expect((await decideStep1(staff.hr.client, id)).error).toBeNull();
    const step2 = await decideStep2(staff.hr.client, id);
    expect(step2.error).toBeNull();
    expect((step2.data as { status: string }).status).toBe("approved");
  });

  it("never lets a line manager decide their own timesheet days", async () => {
    const sql = "select private.timesheet_can_decide($1, $2) as v";
    expect(await asUser<boolean>(staff.finance.id, sql, [owner.orgId, W.finance])).toBe(true);
    expect(await asUser<boolean>(staff.finance.id, sql, [owner.orgId, W.financeOwn])).toBe(false);
    expect(await asUser<boolean>(staff.finance.id, sql, [owner.orgId, W.hr])).toBe(false);
    expect(await asUser<boolean>(staff.finance.id, sql, [owner.orgId, W.nobody])).toBe(false);
    expect(await asUser<boolean>(staff.hr.id, sql, [owner.orgId, W.hr])).toBe(true);
    expect(await asUser<boolean>(staff.hr.id, sql, [owner.orgId, W.finance])).toBe(false);
    expect(await asUser<boolean>(staff.idleFinance.id, sql, [owner.orgId, W.finance])).toBe(false);
    // Another company's worker, even with a line manager's session there.
    expect(await asUser<boolean>(other.id, sql, [owner.orgId, W.owner])).toBe(false);
    expect(await asUser<boolean>(staff.finance.id, sql, [other.orgId, W.elsewhere])).toBe(false);
  });
});

describe("My team's reads", () => {
  it("opens the team reads to a manager someone reports to, and only for their reportees", async () => {
    const to = plus(today, 13);
    for (const who of ["hr", "finance", "ops"] as const) {
      const shifts = await clientOf(who).rpc("team_shifts", {
        p_organisation_id: owner.orgId,
        p_from: today,
        p_to: to,
      });
      expect(shifts.error, who).toBeNull();
      const open = await clientOf(who).rpc("team_open_shifts", {
        p_organisation_id: owner.orgId,
        p_from: today,
        p_to: to,
      });
      expect(open.error, who).toBeNull();
      const cover = await clientOf(who).rpc("team_leave_open_shifts", {
        p_organisation_id: owner.orgId,
      });
      expect(cover.error, who).toBeNull();
    }
    const days = await staff.finance.client.rpc("timesheet_review_days", {
      p_organisation_id: owner.orgId,
      p_from: plus(today, -6),
      p_to: today,
    });
    expect(days.error).toBeNull();
    expect(days.data!.every((d) => d.worker_id === W.finance)).toBe(true);
    // RLS on the leave rows: finance reads their reportee's and their own, nobody else's.
    const rows = await staff.finance.client
      .from("leave_requests")
      .select("worker_id")
      .eq("organisation_id", owner.orgId);
    expect(rows.error).toBeNull();
    expect(new Set(rows.data!.map((r) => r.worker_id))).toEqual(
      sameYear ? new Set([W.finance, W.financeOwn]) : new Set(),
    );
  });

  it("refuses a manager role nobody reports to, as before", async () => {
    const shifts = await staff.idleFinance.client.rpc("team_shifts", {
      p_organisation_id: owner.orgId,
      p_from: today,
      p_to: plus(today, 13),
    });
    expect(shifts.error?.code).toBe("42501");
    const days = await staff.idleFinance.client.rpc("timesheet_review_days", {
      p_organisation_id: owner.orgId,
      p_from: plus(today, -6),
      p_to: today,
    });
    expect(days.error?.code).toBe("42501");
    const board = await staff.idleFinance.client.rpc("attendance_board", {
      p_organisation_id: owner.orgId,
    });
    expect(board.error?.code).toBe("42501");
  });

  it("lets a finance line manager raise a query for their reportee only", async () => {
    const replyBy = plus(today, 7);
    const raise = (client: Client, workerId: string) =>
      client.rpc("raise_staff_query", {
        p_organisation_id: owner.orgId,
        p_worker_id: workerId,
        p_kind: "lateness",
        p_subject: "Lateness on Monday",
        p_body: "You clocked in late for your shift. Please explain.",
        p_reply_by: replyBy,
      });
    const mine = await raise(staff.finance.client, W.finance);
    expect(mine.error).toBeNull();
    expect((await raise(staff.finance.client, W.hr)).error?.code).toBe("MLQY2");
    expect((await raise(staff.finance.client, W.financeOwn)).error?.code).toBe("MLQY2");
    expect((await raise(staff.idleFinance.client, W.finance)).error?.code).toBe("42501");
    // Another manager's reportee's query stays out of finance's reads.
    expect((await raise(staff.hr.client, W.hr)).error).toBeNull();
    const seen = await staff.finance.client
      .from("staff_queries")
      .select("worker_id")
      .eq("organisation_id", owner.orgId);
    expect(seen.error).toBeNull();
    expect(new Set(seen.data!.map((q) => q.worker_id))).toEqual(new Set([W.finance]));
  });
});
