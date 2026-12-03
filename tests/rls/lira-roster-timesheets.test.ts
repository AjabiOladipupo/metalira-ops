/**
 * Slice L2.7: the database side of Lira's timesheet fill-and-approve card (docs/LIRA.md
 * "Timesheet fill-and-approve").
 *
 * - public.lira_timesheet_posted_days(org, from, to) returns the dates in the range that fall in
 *   a posted pay period (an approved regular run, private.timesheet_period_posted), dates only.
 *   Owner, admin, hr and ops_manager; finance, line_manager, a worker, another company and the
 *   anonymous key are refused (42501). More than 62 days, or a range the wrong way round, is
 *   refused (22023). Another company's posted run doesn't show.
 * - The card's writes are the screen's own functions: the person's own day is refused by
 *   add_timesheet_correction (MLTS1) and approve_timesheet_line (MLTA1), whatever asks.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SHA, seedPayrollRun, type SeededRun } from "./helpers/payroll";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = "admin" | "hr" | "finance" | "ops_manager" | "line_manager";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let run: SeededRun;
const staff = {} as Record<Role, TestUser>;

async function addMember(user: TestUser, role: Role, orgId: string, workerId?: string) {
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: orgId, user_id: user.id, role, worker_id: workerId ?? null });
  expect(error).toBeNull();
}

const postedDays = (client: Client, orgId: string, from: string, to: string) =>
  client.rpc("lira_timesheet_posted_days", { p_organisation_id: orgId, p_from: from, p_to: to });

/** Rows as the database owner with triggers off for the transaction. */
async function seedRaw(sql: string, params: unknown[]) {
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

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("lira-rt-owner", "Lira Roster Timesheets Org");
  other = await createTenantUser("lira-rt-other", "Lira Roster Timesheets Other Org");
  for (const role of ["admin", "hr", "finance", "ops_manager", "line_manager"] as const) {
    staff[role] = await createTestUser(`lira-rt-${role}`);
    await addMember(staff[role], role, owner.orgId);
  }
  // October (20 Sep to 19 Oct 2026) prepared and submitted by the owner, approved by finance
  // after the server's check: the period is posted.
  run = await seedPayrollRun(admin, owner, { submit: true });
  const checked = await admin.rpc("record_payroll_approval_check", {
    p_organisation_id: owner.orgId,
    p_run_id: run.runId,
    p_actor: staff.finance.id,
    p_inputs_sha256: SHA,
    p_read_started_at: (await admin.rpc("payroll_clock")).data!,
  });
  expect(checked.error).toBeNull();
  const approved = await staff.finance.client.rpc("approve_payroll_run", {
    p_organisation_id: owner.orgId,
    p_run_id: run.runId,
  });
  expect(approved.error).toBeNull();
});

afterAll(async () => {
  await db?.end();
});

describe("lira_timesheet_posted_days", () => {
  it("returns the posted days in the range, dates only", async () => {
    const { data, error } = await postedDays(owner.client, owner.orgId, "2026-10-17", "2026-10-22");
    expect(error).toBeNull();
    expect(data).toEqual(["2026-10-17", "2026-10-18", "2026-10-19"]);
  });

  it("answers owner, admin, hr and ops_manager", async () => {
    for (const role of ["admin", "hr", "ops_manager"] as const) {
      const { data, error } = await postedDays(
        staff[role].client,
        owner.orgId,
        "2026-09-19",
        "2026-09-20",
      );
      expect(error, role).toBeNull();
      expect(data, role).toEqual(["2026-09-20"]);
    }
  });

  it("refuses finance, line_manager, outsiders and the anonymous key", async () => {
    for (const role of ["finance", "line_manager"] as const) {
      const { error } = await postedDays(
        staff[role].client,
        owner.orgId,
        "2026-10-01",
        "2026-10-02",
      );
      expect(error?.code, role).toBe("42501");
    }
    const outsider = await postedDays(other.client, owner.orgId, "2026-10-01", "2026-10-02");
    expect(outsider.error?.code).toBe("42501");
    const anon = await postedDays(anonClient(), owner.orgId, "2026-10-01", "2026-10-02");
    expect(anon.error).not.toBeNull();
  });

  it("doesn't show another company's posted run", async () => {
    const { data, error } = await postedDays(other.client, other.orgId, "2026-10-01", "2026-10-05");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("refuses more than 62 days or a range the wrong way round", async () => {
    const wide = await postedDays(owner.client, owner.orgId, "2026-09-01", "2026-11-03");
    expect(wide.error?.code).toBe("22023");
    const back = await postedDays(owner.client, owner.orgId, "2026-10-05", "2026-10-01");
    expect(back.error?.code).toBe("22023");
  });
});

describe("the card's writes are the screen's own functions", () => {
  it("refuse the person's own day, whatever asks", async () => {
    // ops_manager's own worker record, with a pending day missing its clock-out.
    const workerId = randomUUID();
    const { error } = await admin.from("workers").insert({
      id: workerId,
      organisation_id: owner.orgId,
      staff_id: `LRT-${workerId.slice(0, 6)}`,
      first_name: "Ada",
      last_name: "Obi",
      employment_type: "permanent",
      start_date: "2025-01-06",
    });
    expect(error).toBeNull();
    await seedRaw(
      "update public.memberships set worker_id = $1 where user_id = $2 and organisation_id = $3",
      [workerId, staff.ops_manager.id, owner.orgId],
    );
    const sheet = randomUUID();
    const line = randomUUID();
    await seedRaw(
      `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, '2026-11-20', '2026-12-19')`,
      [sheet, owner.orgId, workerId],
    );
    await seedRaw(
      `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id, work_date,
         shift_assignment_id, shift_id, post_id, scheduled_minutes, worked_minutes, ot_minutes,
         status, exceptions)
       values ($1, $2, $3, $4, '2026-11-21', gen_random_uuid(), gen_random_uuid(),
         gen_random_uuid(), 720, 0, 0, 'pending', '{no_clock_out}')`,
      [line, owner.orgId, sheet, workerId],
    );
    const correction = await staff.ops_manager.client.rpc("add_timesheet_correction", {
      p_organisation_id: owner.orgId,
      p_line_id: line,
      p_kind: "set_minutes",
      p_minutes: 720,
      p_ot_minutes: 0,
      p_reason: "Filled to rostered hours via Lira on request of Ada Obi",
    });
    expect(correction.error?.code).toBe("MLTS1");
    const approval = await staff.ops_manager.client.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: line,
      p_reason: "Approved via Lira on request of Ada Obi",
    });
    expect(approval.error?.code).toBe("MLTA1");
    const { rows } = await db.query<{ n: string }>(
      "select count(*)::text as n from public.timesheet_corrections where line_id = $1",
      [line],
    );
    expect(rows[0]!.n).toBe("0");
  });
});
