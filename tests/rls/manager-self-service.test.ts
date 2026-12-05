/**
 * Slice MC.2: a linked manager's own self-service against the real database
 * (migration 20261206121000_manager_self_service.sql).
 * - A manager login with an accepted clock-in link reaches its own record only: its own payslips
 *   (my_payslips, open_payslip_document), its own pay estimate, its own days (my_timesheet_days,
 *   refresh_timesheet_lines, dispute_timesheet_line), its own leave (my_leave_calendar,
 *   request_leave, leave_balances for its own record, cancel_leave_request while it waits) and its
 *   own notices (withdraw_worker_consent).
 * - A manager login whose link waits, or that was never linked, reaches none of it.
 * - The refusals stay: no deciding one's own day or leave (MLTA1, MLLQ6), approved leave is HR's to
 *   cancel (MLLQ4), and a role's own answers are unchanged (a linked HR user still reads every
 *   balance; a linked Finance user asking for everyone is still refused).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CONSENT_NOTICES } from "@/lib/messages/consent";
import type { Database } from "@/types/db";

import { addPayrollWorker } from "./helpers/payroll";
import { approveRun, releaseRun, submitRunFor } from "./helpers/payslips";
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
let hr: TestUser;
/** Linked: ops manager, finance, HR. Pending: a link started, not accepted. Plain: never linked. */
const M = {} as Record<"ops" | "fin" | "hrL" | "pending" | "plain", TestUser>;
const W = {} as Record<"ops" | "fin" | "hrL" | "pending" | "plain" | "other", string>;
let today: string;

async function addMember(user: TestUser, role: Role, orgId = owner.orgId): Promise<void> {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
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

/** MC.1 re-review L-C: a record's insert and email changes must be over 7 days old to link. */
async function settle(workerId: string): Promise<void> {
  await asTableOwner(
    `update public.audit_log set at = now() - interval '8 days'
     where entity = 'workers' and entity_id = $1`,
    [workerId],
  );
}

async function recordFor(user: TestUser, orgId = owner.orgId): Promise<string> {
  const { workerId } = await addPayrollWorker(admin, orgId, {
    email: user.email,
    last_name: `Self ${randomUUID().slice(0, 4)}`,
  });
  await settle(workerId);
  return workerId;
}

async function startLink(starter: Client, workerId: string, orgId = owner.orgId): Promise<string> {
  const started = await starter.rpc("start_manager_clock_link", {
    p_organisation_id: orgId,
    p_worker_id: workerId,
  });
  expect(started.error).toBeNull();
  return (started.data as { link_id: string }).link_id;
}

async function link(manager: TestUser, workerId: string, orgId = owner.orgId): Promise<void> {
  const linkId = await startLink(hr.client, workerId, orgId);
  const accepted = await manager.client.rpc("accept_manager_clock_link", { p_link_id: linkId });
  expect(accepted.error).toBeNull();
}

/** A pending timesheet day for `workerId` (triggers off), on `day` (20 Nov to 19 Dec 2026). */
async function dayFor(workerId: string, day: string): Promise<string> {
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
     values ($1, $2, $3, $4, $5, gen_random_uuid(), gen_random_uuid(),
       gen_random_uuid(), 480, 470, 0, 'pending', '{}')`,
    [line, owner.orgId, sheet, workerId, day],
  );
  return line;
}

/** A working day ahead in this leave year (the Monday after `weeks` weeks), or null at year end. */
function mondayAhead(weeks: number): string | null {
  const d = new Date(`${today}T00:00:00Z`);
  const dow = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  d.setUTCDate(d.getUTCDate() + 1 + 7 * weeks - dow);
  const day = d.toISOString().slice(0, 10);
  return day.slice(0, 4) === today.slice(0, 4) ? day : null;
}

let annualTypeId: string;

const requestLeave = (client: Client, day: string) =>
  client.rpc("request_leave", {
    p_organisation_id: owner.orgId,
    p_leave_type_id: annualTypeId,
    p_start_date: day,
    p_end_date: day,
    p_reason: "Family visit",
  });

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("mc2-owner", "Manager Self Service Org");
  hr = await createTestUser("mc2-hr", "Self HR");
  await addMember(hr, "hr");
  const roles = {
    ops: "ops_manager",
    fin: "finance",
    hrL: "hr",
    pending: "finance",
    plain: "ops_manager",
  } as const;
  for (const key of ["ops", "fin", "hrL", "pending", "plain"] as const) {
    M[key] = await createTestUser(`mc2-${key.toLowerCase()}`, `Self ${key}`);
    await addMember(M[key], roles[key]);
    W[key] = await recordFor(M[key]);
  }
  W.other = (await addPayrollWorker(admin, owner.orgId, { first_name: "Other" })).workerId;
  await link(M.ops, W.ops);
  await link(M.fin, W.fin);
  await link(M.hrL, W.hrL);
  await startLink(hr.client, W.pending);

  const { rows } = await db.query<{ today: string }>(
    "select private.org_today($1)::text as today",
    [owner.orgId],
  );
  today = rows[0]!.today;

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
  annualTypeId = type.data!.id;
});

afterAll(async () => {
  await db?.end();
});

describe("own days", () => {
  let mine: string;
  let theirs: string;

  beforeAll(async () => {
    mine = await dayFor(W.fin, "2026-11-23");
    theirs = await dayFor(W.other, "2026-11-23");
  });

  const days = (client: Client) =>
    client.rpc("my_timesheet_days", {
      p_organisation_id: owner.orgId,
      p_from: "2026-11-20",
      p_to: "2026-11-30",
    });

  it("lists only the linked record's days", async () => {
    const { data, error } = await days(M.fin.client);
    expect(error).toBeNull();
    expect((data ?? []).map((d) => d.line_id)).toEqual([mine]);
    expect(data?.[0]?.can_dispute).toBe(true);
  });

  it("lists nothing for a pending or never-linked manager", async () => {
    for (const m of [M.pending, M.plain]) {
      const { data, error } = await days(m.client);
      expect(error).toBeNull();
      expect(data ?? []).toEqual([]);
    }
  });

  it("disputes only the linked record's own day, and still never decides it", async () => {
    const approve = await M.fin.client.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: mine,
    });
    // Finance decides no days at all; an own day is refused either way.
    expect(approve.error).not.toBeNull();
    const other = await M.fin.client.rpc("dispute_timesheet_line", {
      p_line_id: theirs,
      p_reason: "Not my day at all",
    });
    expect(other.error?.code).toBe("P0002");
    for (const m of [M.pending, M.plain]) {
      const refused = await m.client.rpc("dispute_timesheet_line", {
        p_line_id: mine,
        p_reason: "I clocked out at 19:00",
      });
      expect(refused.error?.code).toBe("P0002");
    }
    const sent = await M.fin.client.rpc("dispute_timesheet_line", {
      p_line_id: mine,
      p_reason: "I clocked out at 19:00",
    });
    expect(sent.error).toBeNull();
    const { rows } = await db.query<{ status: string }>(
      "select status from public.timesheet_lines where id = $1",
      [mine],
    );
    expect(rows[0]!.status).toBe("disputed");
    const theirsNow = await db.query<{ status: string }>(
      "select status from public.timesheet_lines where id = $1",
      [theirs],
    );
    expect(theirsNow.rows[0]!.status).toBe("pending");
  });

  it("lets an ops manager linked to the record never approve their own day (MLTA1)", async () => {
    const own = await dayFor(W.ops, "2026-11-24");
    const approve = await M.ops.client.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: own,
    });
    expect(approve.error?.code).toBe("MLTA1");
  });

  it("refreshes the linked record's days for a role that reads no timesheets", async () => {
    const from = mondayAhead(-2) ?? today;
    const refresh = (client: Client, ids?: string[]) =>
      client.rpc("refresh_timesheet_lines", {
        p_organisation_id: owner.orgId,
        p_from: from,
        p_to: today,
        ...(ids ? { p_worker_ids: ids } : {}),
      });
    expect((await refresh(M.fin.client, [W.fin])).error).toBeNull();
    // Another record is simply not among theirs: nothing is refreshed for it.
    expect((await refresh(M.fin.client, [W.other])).data).toEqual({
      inserted: 0,
      updated: 0,
      deleted: 0,
    });
    // A pending link's Finance login reads no timesheets (ops managers keep their own branch).
    expect((await refresh(M.pending.client, [W.pending])).error?.code).toBe("42501");
  });
});

describe("own leave", () => {
  it("reads the calendar and asks for leave for the linked record only", async () => {
    const day = mondayAhead(2);
    if (!day) return;
    const cal = await M.fin.client.rpc("my_leave_calendar", {
      p_organisation_id: owner.orgId,
      p_from: today,
      p_to: `${today.slice(0, 4)}-12-31`,
    });
    expect(cal.error).toBeNull();
    const asked = await requestLeave(M.fin.client, day);
    expect(asked.error).toBeNull();
    const id = (asked.data as { id: string }).id;
    const { rows } = await db.query<{ worker_id: string; status: string }>(
      "select worker_id, status from public.leave_requests where id = $1",
      [id],
    );
    expect(rows[0]).toEqual({ worker_id: W.fin, status: "pending_line_manager" });
    // Their own request reads back under RLS; nobody else's does.
    const read = await M.fin.client.from("leave_requests").select("worker_id");
    expect(new Set((read.data ?? []).map((r) => r.worker_id))).toEqual(new Set([W.fin]));

    // Withdrawn while it waits.
    const cancelled = await M.fin.client.rpc("cancel_leave_request", {
      p_organisation_id: owner.orgId,
      p_request_id: id,
    });
    expect(cancelled.error).toBeNull();
    expect((cancelled.data as { by_worker: boolean }).by_worker).toBe(true);
  });

  it("refuses a pending or never-linked manager", async () => {
    const day = mondayAhead(2);
    if (!day) return;
    for (const m of [M.pending, M.plain]) {
      expect((await requestLeave(m.client, day)).error?.code).toBe("MLCN1");
      const cal = await m.client.rpc("my_leave_calendar", {
        p_organisation_id: owner.orgId,
        p_from: today,
        p_to: today,
      });
      expect(cal.error?.code).toBe("MLCN1");
    }
  });

  it("never cancels someone else's request, and approved own leave stays HR's (MLLQ4)", async () => {
    const day = mondayAhead(3);
    if (!day) return;
    const theirs = await requestLeave(M.ops.client, day);
    expect(theirs.error).toBeNull();
    const theirId = (theirs.data as { id: string }).id;
    const refused = await M.fin.client.rpc("cancel_leave_request", {
      p_organisation_id: owner.orgId,
      p_request_id: theirId,
    });
    expect(refused.error?.code).toBe("42501");

    // The HR user's own request: never their own decision, and once approved, not theirs to cancel.
    const own = await requestLeave(M.hrL.client, day);
    expect(own.error).toBeNull();
    const ownId = (own.data as { id: string }).id;
    const decide = (client: Client, fn: "decide_leave_line_manager" | "decide_leave_hr") =>
      client.rpc(fn, {
        p_organisation_id: owner.orgId,
        p_request_id: ownId,
        p_decision: "approved",
      });
    expect((await decide(M.hrL.client, "decide_leave_line_manager")).error).not.toBeNull();
    expect((await decide(owner.client, "decide_leave_line_manager")).error).toBeNull();
    expect((await decide(M.hrL.client, "decide_leave_hr")).error?.code).toBe("MLLQ6");
    expect((await decide(hr.client, "decide_leave_hr")).error).toBeNull();
    const cancelOwn = await M.hrL.client.rpc("cancel_leave_request", {
      p_organisation_id: owner.orgId,
      p_request_id: ownId,
      p_reason: "Plans changed",
    });
    expect(cancelOwn.error?.code).toBe("MLLQ4");
  });

  it("gives a linked login its own balance only when it asks for its own record", async () => {
    const year = Number(today.slice(0, 4));
    const balances = (client: Client, ids?: string[]) =>
      client.rpc("leave_balances", {
        p_organisation_id: owner.orgId,
        p_year: year,
        ...(ids ? { p_worker_ids: ids } : {}),
      });
    const own = await balances(M.fin.client, [W.fin]);
    expect(own.error).toBeNull();
    expect(new Set((own.data ?? []).map((b) => b.worker_id))).toEqual(new Set([W.fin]));
    // Finance asking for everyone, or for someone else, is still refused.
    expect((await balances(M.fin.client)).error?.code).toBe("42501");
    expect((await balances(M.fin.client, [W.other])).error?.code).toBe("42501");
    // A linked HR user keeps HR's answer for everyone.
    const all = await balances(M.hrL.client);
    expect(all.error).toBeNull();
    expect(new Set((all.data ?? []).map((b) => b.worker_id)).size).toBeGreaterThan(1);
    expect((await balances(M.pending.client, [W.pending])).error?.code).toBe("42501");
  });
});

describe("own notices", () => {
  it("withdraws the linked record's own notice reading; nobody else can", async () => {
    const read = await M.ops.client.rpc("accept_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: "location",
      p_notice_version: CONSENT_NOTICES.location.version,
    });
    expect(read.error).toBeNull();
    const withdrawn = await M.ops.client.rpc("withdraw_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: "location",
    });
    expect(withdrawn.error).toBeNull();
    expect(withdrawn.data).toBe(true);
    const { rows } = await db.query<{ open: number }>(
      `select count(*)::int as open from public.worker_consents
       where worker_id = $1 and kind = 'location' and withdrawn_at is null`,
      [W.ops],
    );
    expect(rows[0]!.open).toBe(0);
    for (const m of [M.pending, M.plain]) {
      const refused = await m.client.rpc("withdraw_worker_consent", {
        p_organisation_id: owner.orgId,
        p_kind: "location",
      });
      expect(refused.error?.code).toBe("MLCN1");
    }
  });
});

describe("own pay", () => {
  let boss: TenantUser;
  let bossHr: TestUser;
  let ops: TestUser;
  let pendingOps: TestUser;
  let mine: { runId: string; workerId: string };
  let theirs: { runId: string; workerId: string };
  let mySlip: string;
  let theirSlip: string;

  beforeAll(async () => {
    boss = await createTenantUser("mc2-boss", "Manager Self Pay Org");
    bossHr = await createTestUser("mc2-boss-hr");
    const finance = await createTestUser("mc2-boss-fin");
    ops = await createTestUser("mc2-boss-ops");
    pendingOps = await createTestUser("mc2-boss-pending");
    await addMember(bossHr, "hr", boss.orgId);
    await addMember(finance, "finance", boss.orgId);
    await addMember(ops, "ops_manager", boss.orgId);
    await addMember(pendingOps, "ops_manager", boss.orgId);
    // The ops manager's own record and another worker, each with a released payslip.
    const own = await addPayrollWorker(admin, boss.orgId, { email: ops.email });
    const other = await addPayrollWorker(admin, boss.orgId, { first_name: "Other" });
    const ownRun = await submitRunFor(admin, boss, own, "2026-09-20");
    await approveRun(admin, boss.orgId, ownRun, finance);
    await releaseRun(admin, boss, ownRun, finance);
    const otherRun = await submitRunFor(admin, boss, other, "2026-08-20");
    await approveRun(admin, boss.orgId, otherRun, finance);
    await releaseRun(admin, boss, otherRun, finance);
    mine = { runId: ownRun, workerId: own.workerId };
    theirs = { runId: otherRun, workerId: other.workerId };
    const slips = await db.query<{ id: string; worker_id: string }>(
      "select id, worker_id from public.payslips where run_id = any ($1::uuid[])",
      [[mine.runId, theirs.runId]],
    );
    mySlip = slips.rows.find((r) => r.worker_id === mine.workerId)!.id;
    theirSlip = slips.rows.find((r) => r.worker_id === theirs.workerId)!.id;
    const pendingRecord = await recordFor(pendingOps, boss.orgId);
    await settle(mine.workerId);
    const linkId = await startLink(bossHr.client, mine.workerId, boss.orgId);
    expect(
      (await ops.client.rpc("accept_manager_clock_link", { p_link_id: linkId })).error,
    ).toBeNull();
    await startLink(bossHr.client, pendingRecord, boss.orgId);
  });

  it("lists the linked record's released payslips only", async () => {
    const { data, error } = await ops.client.rpc("my_payslips", { p_organisation_id: boss.orgId });
    expect(error).toBeNull();
    const ids = (data as { payslip_id: string }[]).map((p) => p.payslip_id);
    expect(ids).toEqual([mySlip]);
    expect(JSON.stringify(data)).not.toContain(theirs.workerId);
  });

  it("opens only the linked record's own payslip", async () => {
    const own = await ops.client.rpc("open_payslip_document", {
      p_organisation_id: boss.orgId,
      p_payslip_id: mySlip,
    });
    // Past the ownership check: no PDF made in this set-up.
    expect(own.error?.code).toBe("MLPD3");
    const other = await ops.client.rpc("open_payslip_document", {
      p_organisation_id: boss.orgId,
      p_payslip_id: theirSlip,
    });
    expect(other.error?.code).toBe("P0002");
  });

  it("works out the estimate for the linked record only", async () => {
    const { data, error } = await ops.client.rpc("my_pay_estimate_inputs", {
      p_organisation_id: boss.orgId,
    });
    expect(error).toBeNull();
    const raw = data as Record<string, unknown>;
    expect(raw.worker_id).toBe(mine.workerId);
    expect(JSON.stringify(raw)).not.toContain(theirs.workerId);
  });

  it("gives a pending link nothing", async () => {
    const slips = await pendingOps.client.rpc("my_payslips", { p_organisation_id: boss.orgId });
    expect(slips.error?.code).toBe("42501");
    const est = await pendingOps.client.rpc("my_pay_estimate_inputs", {
      p_organisation_id: boss.orgId,
    });
    expect(est.error?.code).toBe("42501");
    const open = await pendingOps.client.rpc("open_payslip_document", {
      p_organisation_id: boss.orgId,
      p_payslip_id: mySlip,
    });
    expect(open.error?.code).toBe("P0002");
  });
});
