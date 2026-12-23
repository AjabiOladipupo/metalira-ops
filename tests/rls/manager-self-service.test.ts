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

import { addDays } from "@/lib/dates";
import { CONSENT_NOTICES, INCIDENT_PHOTO_NOTICE } from "@/lib/messages/consent";
import type { Database } from "@/types/db";

import { addPayrollWorker } from "./helpers/payroll";
import { approveRun, releaseRun, submitRunFor } from "./helpers/payslips";
import { needsLeaveRoom } from "./helpers/leave-room";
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
async function asTableOwner(sql: string, params: unknown[], setting?: string): Promise<void> {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    // An always-on guard's own switch, for set-up rows it otherwise refuses.
    if (setting) await db.query("select set_config($1, 'on', true)", [setting]);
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

/**
 * A timesheet day for `workerId` (triggers off), on `day`, in the pay period `period` (default
 * 20 Nov to 19 Dec 2026), pending unless `status` says otherwise.
 */
async function dayFor(
  workerId: string,
  day: string,
  opts: { status?: "pending" | "approved"; period?: [string, string]; orgId?: string } = {},
): Promise<string> {
  const line = randomUUID();
  const [start, end] = opts.period ?? ["2026-11-20", "2026-12-19"];
  const orgId = opts.orgId ?? owner.orgId;
  // One timesheet a worker and period: reuse it when an earlier day made it.
  await asTableOwner(
    `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
     values ($1, $2, $3, $4, $5)
     on conflict (organisation_id, worker_id, period_start) do nothing`,
    [randomUUID(), orgId, workerId, start, end],
  );
  const { rows } = await db.query<{ id: string }>(
    `select id from public.timesheets
     where organisation_id = $1 and worker_id = $2 and period_start = $3`,
    [orgId, workerId, start],
  );
  const sheet = rows[0]!.id;
  await asTableOwner(
    `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id, work_date,
       shift_assignment_id, shift_id, post_id, scheduled_minutes, worked_minutes, ot_minutes,
       status, exceptions)
     values ($1, $2, $3, $4, $5, gen_random_uuid(), gen_random_uuid(),
       gen_random_uuid(), 480, 470, 0, $6, '{}')`,
    [line, orgId, sheet, workerId, day, opts.status ?? "pending"],
  );
  return line;
}

/** Each self-service call the worker app makes, for one company and record (review fixes). */
function selfCalls(
  client: Client,
  orgId: string,
  ids: { workerId: string; lineId: string; requestId: string; typeId: string },
) {
  const year = Number(today.slice(0, 4));
  return {
    requestLeave: () =>
      client.rpc("request_leave", {
        p_organisation_id: orgId,
        p_leave_type_id: ids.typeId,
        p_start_date: today,
        p_end_date: today,
        p_reason: "Family visit",
      }),
    calendar: () =>
      client.rpc("my_leave_calendar", { p_organisation_id: orgId, p_from: today, p_to: today }),
    cancelLeave: () =>
      client.rpc("cancel_leave_request", {
        p_organisation_id: orgId,
        p_request_id: ids.requestId,
      }),
    withdraw: () =>
      client.rpc("withdraw_worker_consent", { p_organisation_id: orgId, p_kind: "location" }),
    balances: () =>
      client.rpc("leave_balances", {
        p_organisation_id: orgId,
        p_year: year,
        p_worker_ids: [ids.workerId],
      }),
    refresh: () =>
      client.rpc("refresh_timesheet_lines", {
        p_organisation_id: orgId,
        p_from: "2026-11-20",
        p_to: "2026-11-30",
        p_worker_ids: [ids.workerId],
      }),
    dispute: () =>
      client.rpc("dispute_timesheet_line", { p_line_id: ids.lineId, p_reason: "Not right at all" }),
    payslips: () => client.rpc("my_payslips", { p_organisation_id: orgId }),
    days: () =>
      client.rpc("my_timesheet_days", {
        p_organisation_id: orgId,
        p_from: "2026-11-20",
        p_to: "2026-11-30",
      }),
    estimate: () => client.rpc("my_pay_estimate_inputs", { p_organisation_id: orgId }),
  };
}

/**
 * Every call refused: the writes and the leave reads with MLCN1 or 42501, the dispute not found,
 * the payslips and estimate refused, the days empty. `refresh` is left out when the role reads
 * timesheets anyway (an ops manager), where it refreshes nobody's own record but its role's.
 */
async function expectAllRefused(
  calls: ReturnType<typeof selfCalls>,
  opts: { refresh: boolean } = { refresh: true },
): Promise<void> {
  expect((await calls.requestLeave()).error?.code).toBe("MLCN1");
  expect((await calls.calendar()).error?.code).toBe("MLCN1");
  // MLLQ6: after an unlink the record stays the person's own for refusals (MC.1 default 12).
  expect(["42501", "MLCN1", "MLLQ6", "P0002"]).toContain((await calls.cancelLeave()).error?.code);
  expect((await calls.withdraw()).error?.code).toBe("MLCN1");
  expect((await calls.balances()).error?.code).toBe("42501");
  if (opts.refresh) expect((await calls.refresh()).error?.code).toBe("42501");
  expect((await calls.dispute()).error?.code).toBe("P0002");
  const slips = await calls.payslips();
  if (slips.error) expect(slips.error.code).toBe("42501");
  else expect(slips.data).toEqual([]);
  const days = await calls.days();
  expect(days.error).toBeNull();
  expect(days.data ?? []).toEqual([]);
  expect((await calls.estimate()).error?.code).toBe("42501");
}

/** The next Monday: a working day ahead. */
function nextMonday(): string {
  const d = new Date(`${today}T00:00:00Z`);
  const dow = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  d.setUTCDate(d.getUTCDate() + 8 - dow);
  return d.toISOString().slice(0, 10);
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
    const from = addDays(today, -14);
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
  it("reads the calendar and asks for leave for the linked record only", async (ctx) => {
    const day = nextMonday();
    needsLeaveRoom(ctx, today, day);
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

  it("refuses a pending or never-linked manager", async (ctx) => {
    const day = nextMonday();
    needsLeaveRoom(ctx, today, day);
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

  it("never cancels someone else's request, and approved own leave stays HR's (MLLQ4)", async (ctx) => {
    const day = nextMonday();
    needsLeaveRoom(ctx, today, day);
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

  it("never withdraws the incident photo notice from a linked manager login (review L3)", async () => {
    const read = await M.ops.client.rpc("accept_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: "incident_photo",
      p_notice_version: INCIDENT_PHOTO_NOTICE.version,
    });
    expect(read.error).toBeNull();
    const refused = await M.ops.client.rpc("withdraw_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: "incident_photo",
    });
    expect(refused.error?.code).toBe("MLCN1");
    const { rows } = await db.query<{ open: number }>(
      `select count(*)::int as open from public.worker_consents
       where worker_id = $1 and kind = 'incident_photo' and withdrawn_at is null`,
      [W.ops],
    );
    expect(rows[0]!.open).toBe(1);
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

  it("gives a manager login holding a record with no accepted link nothing (money review L2)", async () => {
    // Set-up with the secret key gives an ops manager someone else's record, with no link: the
    // payslip reads, the PDF and the estimate find nothing.
    const forced = await createTestUser("mc2-boss-forced");
    await addMember(forced, "ops_manager", boss.orgId);
    const set = await admin
      .from("memberships")
      .update({ worker_id: theirs.workerId })
      .eq("organisation_id", boss.orgId)
      .eq("user_id", forced.id);
    expect(set.error).toBeNull();
    const slips = await forced.client.rpc("my_payslips", { p_organisation_id: boss.orgId });
    expect(slips.error?.code).toBe("42501");
    const open = await forced.client.rpc("open_payslip_document", {
      p_organisation_id: boss.orgId,
      p_payslip_id: theirSlip,
    });
    expect(open.error?.code).toBe("P0002");
    const est = await forced.client.rpc("my_pay_estimate_inputs", {
      p_organisation_id: boss.orgId,
    });
    expect(est.error?.code).toBe("42501");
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

describe("review fixes (5 Dec 2026)", () => {
  let other: TenantUser;
  let otherWorker: string;
  let otherLine: string;
  let otherType: string;

  beforeAll(async () => {
    other = await createTenantUser("mc2-other", "Manager Self Service Other Org");
    otherWorker = (await addPayrollWorker(admin, other.orgId, { first_name: "Elsewhere" }))
      .workerId;
    otherLine = await dayFor(otherWorker, "2026-11-25", { orgId: other.orgId });
    const preset = await other.client.rpc("apply_leave_preset", {
      p_organisation_id: other.orgId,
      p_preset: "B",
    });
    expect(preset.error).toBeNull();
    const type = await admin
      .from("leave_types")
      .select("id")
      .eq("organisation_id", other.orgId)
      .eq("code", "annual")
      .single();
    otherType = type.data!.id;
  });

  it("refuses an unlinked, a cancelled and a declined link everything (security L1, money L1)", async () => {
    const unlinked = await createTestUser("mc2-unlinked", "Self unlinked");
    const cancelled = await createTestUser("mc2-cancelled", "Self cancelled");
    const declined = await createTestUser("mc2-declined", "Self declined");
    const rec = {} as Record<"unlinked" | "cancelled" | "declined", string>;
    for (const [key, user] of [
      ["unlinked", unlinked],
      ["cancelled", cancelled],
      ["declined", declined],
    ] as const) {
      await addMember(user, "finance");
      rec[key] = await recordFor(user);
    }
    // Unlinked: accepted, used (a day, a notice, a leave request), then unlinked by the owner.
    await link(unlinked, rec.unlinked);
    const oldDay = await dayFor(rec.unlinked, "2026-11-26");
    expect(
      (
        await unlinked.client.rpc("accept_worker_consent", {
          p_organisation_id: owner.orgId,
          p_kind: "location",
          p_notice_version: CONSENT_NOTICES.location.version,
        })
      ).error,
    ).toBeNull();
    const day = nextMonday();
    let oldRequest: string = randomUUID();
    // Late in December it can't be asked for; every call is refused for any id.
    if (day.slice(0, 4) === today.slice(0, 4)) {
      const asked = await requestLeave(unlinked.client, day);
      expect(asked.error).toBeNull();
      oldRequest = (asked.data as { id: string }).id;
    }
    const unlink = await owner.client.rpc("unlink_manager_clock_link", {
      p_organisation_id: owner.orgId,
      p_worker_id: rec.unlinked,
    });
    expect(unlink.error).toBeNull();
    // Cancelled by HR while it waited; declined by the manager.
    const cancelledLink = await startLink(hr.client, rec.cancelled);
    expect(
      (
        await hr.client.rpc("cancel_manager_clock_link", {
          p_organisation_id: owner.orgId,
          p_link_id: cancelledLink,
        })
      ).error,
    ).toBeNull();
    const declinedLink = await startLink(hr.client, rec.declined);
    expect(
      (
        await declined.client.rpc("cancel_manager_clock_link", {
          p_organisation_id: owner.orgId,
          p_link_id: declinedLink,
        })
      ).error,
    ).toBeNull();

    await expectAllRefused(
      selfCalls(unlinked.client, owner.orgId, {
        workerId: rec.unlinked,
        lineId: oldDay,
        requestId: oldRequest,
        typeId: annualTypeId,
      }),
    );
    for (const [user, workerId] of [
      [cancelled, rec.cancelled],
      [declined, rec.declined],
    ] as const) {
      const line = await dayFor(workerId, "2026-11-26");
      await expectAllRefused(
        selfCalls(user.client, owner.orgId, {
          workerId,
          lineId: line,
          requestId: randomUUID(),
          typeId: annualTypeId,
        }),
      );
    }
    // The unlinked record's day and request are untouched.
    const { rows } = await db.query<{ status: string }>(
      "select status from public.timesheet_lines where id = $1",
      [oldDay],
    );
    expect(rows[0]!.status).toBe("pending");
  });

  it("refuses a linked manager every call with another company's ids", async () => {
    for (const m of [M.fin, M.ops]) {
      await expectAllRefused(
        selfCalls(m.client, other.orgId, {
          workerId: otherWorker,
          lineId: otherLine,
          requestId: randomUUID(),
          typeId: otherType,
        }),
      );
      // Their own record's id in the other company is no better.
      const own = m === M.fin ? W.fin : W.ops;
      const calls = selfCalls(m.client, other.orgId, {
        workerId: own,
        lineId: otherLine,
        requestId: randomUUID(),
        typeId: otherType,
      });
      expect((await calls.balances()).error?.code).toBe("42501");
      expect((await calls.refresh()).error?.code).toBe("42501");
      const open = await m.client.rpc("open_payslip_document", {
        p_organisation_id: other.orgId,
        p_payslip_id: randomUUID(),
      });
      expect(open.error).not.toBeNull();
    }
    const { rows } = await db.query<{ status: string }>(
      "select status from public.timesheet_lines where id = $1",
      [otherLine],
    );
    expect(rows[0]!.status).toBe("pending");
  });

  it("gives a manager login holding a record with no accepted link nothing (money review L2)", async () => {
    const forced = await createTestUser("mc2-forced", "Self forced");
    await addMember(forced, "finance");
    const record = await recordFor(forced);
    const line = await dayFor(record, "2026-11-27");
    const set = await admin
      .from("memberships")
      .update({ worker_id: record })
      .eq("organisation_id", owner.orgId)
      .eq("user_id", forced.id);
    expect(set.error).toBeNull();
    const calls = selfCalls(forced.client, owner.orgId, {
      workerId: record,
      lineId: line,
      requestId: randomUUID(),
      typeId: annualTypeId,
    });
    const days = await calls.days();
    expect(days.error).toBeNull();
    expect(days.data ?? []).toEqual([]);
    expect((await calls.dispute()).error?.code).toBe("P0002");
    expect((await calls.payslips()).error?.code).toBe("42501");
    expect((await calls.estimate()).error?.code).toBe("42501");
  });

  describe("posted and invoiced days stay as they are (security L1 c)", () => {
    const PERIOD: [string, string] = ["2026-09-20", "2026-10-19"];
    const posted = {} as Record<"fin" | "ops", string>;
    const invoiced = {} as Record<"fin" | "ops", string>;

    beforeAll(async () => {
      // Approved days, then a released regular run for 20 Sep to 19 Oct 2026 (for someone else)
      // posts their period.
      posted.fin = await dayFor(W.fin, "2026-09-23", { status: "approved", period: PERIOD });
      posted.ops = await dayFor(W.ops, "2026-09-24", { status: "approved", period: PERIOD });
      const finance = await createTestUser("mc2-run-fin");
      await addMember(finance, "finance");
      const someone = await addPayrollWorker(admin, owner.orgId, { first_name: "Payroll" });
      const runId = await submitRunFor(admin, owner, someone, PERIOD[0]);
      await approveRun(admin, owner.orgId, runId, finance);
      await releaseRun(admin, owner, runId, finance);
      invoiced.fin = await dayFor(W.fin, "2026-11-28", { status: "approved" });
      invoiced.ops = await dayFor(W.ops, "2026-11-28", { status: "approved" });
      // Each invoiced day's Work Unit on a posted invoice (triggers and foreign keys off).
      for (const key of ["fin", "ops"] as const) {
        const unit = randomUUID();
        const invoice = randomUUID();
        const line = randomUUID();
        const worker = key === "fin" ? W.fin : W.ops;
        await asTableOwner(
          `insert into public.work_units (id, organisation_id, kind, contract_id, site_id, post_id,
             shift_id, timesheet_line_id, worker_id, approved_decision_id, work_date, unit,
             quantity_minutes, contract_type, billable, status)
           values ($1, $2, 'shift_post', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
             gen_random_uuid(), $3, $4, gen_random_uuid(), '2026-11-28', 'shift', 480,
             'manned_post', true, 'approved')`,
          [unit, owner.orgId, invoiced[key], worker],
        );
        const value = 9000 + (key === "fin" ? 1 : 2);
        const W_ON = "metalira.invoice_write";
        await asTableOwner(
          `insert into public.invoices (id, organisation_id, client_id, contract_id, period_from,
             period_to, priced_on, vat_treatment, vat_rate_bps, client_deducts_wht,
             client_withholds_vat, subtotal_kobo, vatable_kobo, vat_kobo, total_kobo,
             expected_wht_kobo, expected_vat_withheld_kobo, inputs_sha256, created_by, lifecycle)
           values ($1, $2, gen_random_uuid(), gen_random_uuid(), '2026-11-20', '2026-12-19',
             '2026-12-01', 'not_registered', 0, 'not_deducted', false, 0, 0, 0, 0, 0, 0,
             repeat('a', 64), $3, 'draft')`,
          [invoice, owner.orgId, owner.id],
          W_ON,
        );
        await asTableOwner(
          `insert into public.invoice_lines (id, organisation_id, invoice_id, position, kind,
             description, source_summary, unit, quantity, unit_rate_kobo, amount_kobo, vatable,
             service_type, wht_rate_bps, expected_wht_kobo, manual_quantity, manual_reason)
           values ($1, $2, $3, 1, 'manual', 'Guarding', 'One shift', 'manual', '1', 0, 0, false,
             'services', 0, 0, 1, 'Test line')`,
          [line, owner.orgId, invoice],
          W_ON,
        );
        await asTableOwner(
          `insert into public.invoice_line_sources (organisation_id, invoice_id, line_id,
             contract_id, kind, work_unit_id, part, minutes, stands)
           values ($1, $2, $3, gen_random_uuid(), 'work_unit', $4, 'normal', 480, true)`,
          [owner.orgId, invoice, line, unit],
          W_ON,
        );
        await asTableOwner(
          `update public.invoices
           set lifecycle = 'posted', number = 'INV-' || $3::text, number_value = $3::bigint,
             issue_date = '2026-12-01', due_date = '2026-12-31', terms_days = 30,
             organisation_bank_account_id = gen_random_uuid(), posted_by = $4, posted_at = now(),
             supplier_legal_name = 'Supplier Ltd', client_legal_name = 'Client Ltd',
             supplier_tin = '12345678-0001'
           where organisation_id = $1 and id = $2`,
          [owner.orgId, invoice, value, owner.id],
          W_ON,
        );
      }
    });

    const snapshot = async (ids: string[]) =>
      (
        await db.query<{ id: string; status: string; worked_minutes: number }>(
          `select id, status, worked_minutes from public.timesheet_lines
           where id = any ($1::uuid[]) order by id`,
          [ids],
        )
      ).rows;

    for (const key of ["fin", "ops"] as const) {
      it(`as a linked ${key === "fin" ? "Finance user" : "ops manager"}: refresh leaves a posted day, the dispute is refused (MLTA5, MLINB)`, async () => {
        const m = M[key];
        const worker = key === "fin" ? W.fin : W.ops;
        const before = await snapshot([posted[key], invoiced[key]]);
        const refreshed = await m.client.rpc("refresh_timesheet_lines", {
          p_organisation_id: owner.orgId,
          p_from: PERIOD[0],
          p_to: PERIOD[1],
          p_worker_ids: [worker],
        });
        expect(refreshed.error).toBeNull();
        expect(await snapshot([posted[key], invoiced[key]])).toEqual(before);
        const postedDispute = await m.client.rpc("dispute_timesheet_line", {
          p_line_id: posted[key],
          p_reason: "I stayed late that day",
        });
        expect(postedDispute.error?.code).toBe("MLTA5");
        const invoicedDispute = await m.client.rpc("dispute_timesheet_line", {
          p_line_id: invoiced[key],
          p_reason: "I stayed late that day",
        });
        expect(invoicedDispute.error?.code).toBe("MLINB");
        expect(await snapshot([posted[key], invoiced[key]])).toEqual(before);
      });
    }
  });
});
