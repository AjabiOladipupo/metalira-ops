/**
 * Slice L2.7: the database side of Lira's timesheet fill-and-approve card (docs/LIRA.md
 * "Timesheet fill-and-approve").
 *
 * - public.lira_timesheet_posted_days(org, from, to) returns the dates in the range that fall in
 *   a posted pay period (an approved regular run, private.timesheet_period_posted), dates only.
 *   Owner, admin, hr, ops_manager and a line manager (the line_manager role, or any role named
 *   as someone's line manager); finance, a worker, another company and the anonymous key are
 *   refused (42501). More than 62 days, or a range the wrong way round, is
 *   refused (22023). Another company's posted run doesn't show.
 * - The card's writes are the screen's own functions: the person's own day is refused by
 *   add_timesheet_correction (MLTS1) and approve_timesheet_line (MLTA1), whatever asks.
 * - public.lira_fill_approve_day (review of PR #129, 3 Dec 2026) does one day in one
 *   transaction: fills (a set_minutes correction with reason and actor) and approves, or saves
 *   nothing. It refuses a day that changed since the card (a clock-out synced after Confirm,
 *   MLTF1), a day in a posted pay period (MLTF2), a role other than owner, hr and ops_manager
 *   (42501), hr for a day not theirs to decide (42501), the person's own day (MLTA1), and another
 *   company's day (42501 for its company, P0002 for its line).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { loadPostedDays } from "@/server/capabilities/hr-card-data";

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
  insertMembership,
} from "./helpers/supabase";

type Role = "admin" | "hr" | "finance" | "ops_manager" | "line_manager";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let run: SeededRun;
const staff = {} as Record<Role, TestUser>;

async function addMember(user: TestUser, role: Role, orgId: string, workerId?: string) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
    worker_id: workerId ?? null,
  });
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

  it("answers owner, admin, hr, ops_manager and line_manager", async () => {
    for (const role of ["admin", "hr", "ops_manager", "line_manager"] as const) {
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

  it("refuses finance, outsiders and the anonymous key", async () => {
    const { error } = await postedDays(
      staff.finance.client,
      owner.orgId,
      "2026-10-01",
      "2026-10-02",
    );
    expect(error?.code).toBe("42501");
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
      p_reason: "Filled to rota hours via Lira on request of Ada Obi",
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

// ---------------------------------------------------------------------------
// public.lira_fill_approve_day: one day of the card in one transaction
// ---------------------------------------------------------------------------

const CENTRE = "SRID=4326;POINT(3.3611 6.4474)";
const DAY = addDays(lagosToday(), -3);
/** In October's period (20 Sep to 19 Oct 2026), which the run above posts. */
const POSTED_DAY = "2026-10-05";
const at = (day: string, time: string) => new Date(`${day}T${time}:00+01:00`);
const FILL_REASON = "Filled to rota hours via Lira on request of Ada Obi";
const APPROVE_REASON = "Approved via Lira on request of Ada Obi";

let fillCounter = 0;

async function addSite(orgId: string): Promise<string> {
  const { data: clientId, error } = await admin.rpc("create_client", {
    p_organisation_id: orgId,
    p_name: `Fill client ${randomUUID().slice(0, 6)}`,
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@client.example",
  });
  expect(error).toBeNull();
  const row = await admin
    .from("sites")
    .insert({
      organisation_id: orgId,
      client_id: clientId!,
      name: `Fill site ${randomUUID().slice(0, 6)}`,
      centre: CENTRE,
    } as never)
    .select("id")
    .single();
  expect(row.error).toBeNull();
  return row.data!.id;
}

async function addFillWorker(
  orgId: string,
  lineManagerMembershipId: string | null = null,
): Promise<string> {
  fillCounter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `LFA-${String(fillCounter).padStart(4, "0")}-${randomUUID().slice(0, 4)}`,
      first_name: "Musa",
      last_name: `Bello ${fillCounter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      line_manager_membership_id: lineManagerMembershipId,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

/** A manned-post shift 07:00 to 19:00 on `day` for the worker, triggers off; returns its id. */
async function rosteredDay(
  orgId: string,
  siteId: string,
  workerId: string,
  day: string,
  times?: { starts: Date; ends: Date },
) {
  const [contract, post, shift, assignment] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  const starts = times?.starts ?? at(day, "07:00");
  const ends = times?.ends ?? at(day, "19:00");
  await seedRaw(
    `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
     values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
    [contract, orgId, randomUUID(), `LFA-${contract.slice(0, 8)}`],
  );
  await seedRaw(
    `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
     values ($1, $2, $3, $4, $5, 'Guard', 'Day', 'shift', $6)`,
    [post, orgId, contract, siteId, `Gate ${post.slice(0, 6)} · Day`, day],
  );
  await seedRaw(
    `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
    [shift, orgId, post, contract, siteId, day, starts, ends],
  );
  await seedRaw(
    `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
    [assignment, orgId, shift, siteId, day, workerId, starts, ends],
  );
  return assignment;
}

/** A self punch inside the geofence, inserted as the database owner with triggers on. */
async function punchAt(
  orgId: string,
  siteId: string,
  workerId: string,
  assignment: string,
  kind: "in" | "out",
  when: Date,
) {
  const id = randomUUID();
  await db.query(
    `insert into public.punches (id, organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
       shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
       clock_drift_seconds, geofence_result, flags, payload_hash, created_at)
     values ($1, $2, $3, $4, 'self', $5, $6, $7, $8, $9, $9, $9, 'elapsed', 0, 'inside', '{}',
       md5(gen_random_uuid()::text), $9)`,
    [id, orgId, workerId, kind, randomUUID(), randomUUID(), assignment, siteId, when],
  );
  return id;
}

interface FillLine {
  id: string;
  status: string;
  scheduled_minutes: number;
  worked_minutes: number;
  ot_minutes: number;
  needs_review: boolean;
  exceptions: string[];
  in_punch_id: string | null;
  out_punch_id: string | null;
  shift_assignment_id: string | null;
  post_id: string | null;
}

/**
 * A pending day refreshed as the owner, as the card read it: a clock-in and no clock-out, or
 * (`noClockIn`) a clock-out only, a no-show.
 */
async function missingClockOut(
  orgId: string,
  asOwner: Client,
  day = DAY,
  options: {
    noClockIn?: boolean;
    lineManagerMembershipId?: string;
    workerId?: string;
    /** A shift from 2 hours ago to 2 hours from now, clocked in: still running. */
    running?: { starts: Date; ends: Date };
  } = {},
): Promise<{ line: FillLine; workerId: string; siteId: string; assignment: string }> {
  const siteId = await addSite(orgId);
  const workerId =
    options.workerId ?? (await addFillWorker(orgId, options.lineManagerMembershipId ?? null));
  const assignment = await rosteredDay(orgId, siteId, workerId, day, options.running);
  if (options.running) {
    const clockIn = new Date(options.running.starts.getTime() + 2 * 60_000);
    await punchAt(orgId, siteId, workerId, assignment, "in", clockIn);
  } else if (options.noClockIn) {
    await punchAt(orgId, siteId, workerId, assignment, "out", at(day, "19:01"));
  } else {
    await punchAt(orgId, siteId, workerId, assignment, "in", at(day, "07:02"));
  }
  const refreshed = await asOwner.rpc("refresh_timesheet_lines", {
    p_organisation_id: orgId,
    p_from: day,
    p_to: day,
  });
  expect(refreshed.error).toBeNull();
  const { rows } = await db.query<FillLine>(
    `select id, status, scheduled_minutes, worked_minutes, ot_minutes, needs_review, exceptions,
       in_punch_id, out_punch_id, shift_assignment_id, post_id
     from public.timesheet_lines where shift_assignment_id = $1`,
    [assignment],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]!.status).toBe("pending");
  expect(options.noClockIn ? rows[0]!.in_punch_id : rows[0]!.out_punch_id).toBeNull();
  return { line: rows[0]!, workerId, siteId, assignment };
}

const pinnedOf = (l: FillLine) => ({
  status: l.status,
  scheduled_minutes: l.scheduled_minutes,
  worked_minutes: l.worked_minutes,
  ot_minutes: l.ot_minutes,
  needs_review: l.needs_review,
  exceptions: [...l.exceptions].sort(),
  in_punch_id: l.in_punch_id,
  out_punch_id: l.out_punch_id,
  shift_assignment_id: l.shift_assignment_id,
  post_id: l.post_id,
});

const fillDay = (
  client: Client,
  orgId: string,
  line: FillLine,
  pinned = pinnedOf(line),
  kind: "fill" | "adjust" | "adjust_approve" = "fill",
) =>
  client.rpc("lira_fill_approve_day", {
    p_organisation_id: orgId,
    p_line_id: line.id,
    p_kind: kind,
    p_minutes: line.scheduled_minutes,
    p_pinned: pinned,
    p_reason: FILL_REASON,
    p_approve_reason: APPROVE_REASON,
  });

/** Nothing of the day was saved: still pending, no correction, no decision. */
async function untouched(lineId: string) {
  const { rows } = await db.query<{ status: string; corrections: string; decisions: string }>(
    `select l.status,
       (select count(*) from public.timesheet_corrections c where c.line_id = l.id)::text as corrections,
       (select count(*) from public.timesheet_decisions d where d.line_id = l.id)::text as decisions
     from public.timesheet_lines l where l.id = $1`,
    [lineId],
  );
  expect(rows[0]).toEqual({ status: "pending", corrections: "0", decisions: "0" });
}

describe("lira_fill_approve_day", () => {
  it("never fills or adjusts a day with approved half-day leave (slice 3.3)", async () => {
    const { line, workerId } = await missingClockOut(owner.orgId, owner.client);
    const type = randomUUID();
    await seedRaw(
      `insert into public.leave_types (id, organisation_id, code, name, counting, paid)
       values ($1, $2, $3, $4, 'working_days', true)`,
      [type, owner.orgId, `half_${type.slice(0, 6)}`, `Half ${type.slice(0, 6)}`],
    );
    await seedRaw(
      `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
         start_date, end_date, days, half, status, decided_at)
       values ($1, $2, $3, extract(year from $4::date), $4::date, $4::date, 0.5, 'morning',
         'approved', now())`,
      [owner.orgId, workerId, type, DAY],
    );
    for (const kind of ["fill", "adjust", "adjust_approve"] as const) {
      const out = await fillDay(owner.client, owner.orgId, line, pinnedOf(line), kind);
      expect(out.error?.code).toBe("MLTF3");
      expect(out.error?.message).toContain("Half-day leave");
    }
    await untouched(line.id);
    const seen = await staff.ops_manager.client.rpc("half_leave_days", {
      p_organisation_id: owner.orgId,
      p_from: DAY,
      p_to: DAY,
    });
    expect(seen.data).toContainEqual({ worker_id: workerId, leave_date: DAY });
  });

  it("fills and approves one day in one call, with the correction's reason and actor", async () => {
    const { line } = await missingClockOut(owner.orgId, owner.client);
    expect(line.scheduled_minutes).toBe(720);
    const { data, error } = await fillDay(staff.ops_manager.client, owner.orgId, line);
    expect(error).toBeNull();
    expect(data).toMatchObject({ line_id: line.id, filled: true, worked_minutes: 720 });
    const { rows } = await db.query<{
      status: string;
      worked_minutes: number;
      ot_minutes: number;
      kind: string;
      minutes: number;
      reason: string;
      actor_id: string;
    }>(
      `select l.status, l.worked_minutes, l.ot_minutes, c.kind, c.minutes, c.reason, c.actor_id
       from public.timesheet_lines l
       join public.timesheet_corrections c on c.line_id = l.id
       where l.id = $1`,
      [line.id],
    );
    expect(rows).toEqual([
      {
        status: "approved",
        worked_minutes: 720,
        ot_minutes: 0,
        kind: "set_minutes",
        minutes: 720,
        reason: FILL_REASON,
        actor_id: staff.ops_manager.id,
      },
    ]);
  });

  it("refuses a day that changed since the card (a clock-out synced after Confirm)", async () => {
    const { line, workerId, siteId, assignment } = await missingClockOut(owner.orgId, owner.client);
    // The offline clock-out arrives after the card was made: 07:02 to 21:30 has overtime.
    await punchAt(owner.orgId, siteId, workerId, assignment, "out", at(DAY, "21:30"));
    const { error } = await fillDay(staff.ops_manager.client, owner.orgId, line);
    expect(error?.code).toBe("MLTF1");
    await untouched(line.id);
    // The refusal rolled back the function's own refresh too. Once the day is refreshed (as
    // opening Timesheets does), it shows the clock-out and its overtime for a person.
    const refreshed = await owner.client.rpc("refresh_timesheet_lines", {
      p_organisation_id: owner.orgId,
      p_from: DAY,
      p_to: DAY,
    });
    expect(refreshed.error).toBeNull();
    const { rows } = await db.query<{ out_punch_id: string | null; ot_minutes: number }>(
      "select out_punch_id, ot_minutes from public.timesheet_lines where id = $1",
      [line.id],
    );
    expect(rows[0]!.out_punch_id).not.toBeNull();
    expect(rows[0]!.ot_minutes).toBeGreaterThan(0);
  });

  it("refuses when any pinned value differs: minutes, flags or punch ids", async () => {
    const { line } = await missingClockOut(owner.orgId, owner.client);
    const pinned = pinnedOf(line);
    for (const changed of [
      { ...pinned, worked_minutes: pinned.worked_minutes + 5 },
      { ...pinned, exceptions: [] },
      { ...pinned, in_punch_id: randomUUID() },
      { ...pinned, out_punch_id: randomUUID() },
      { ...pinned, scheduled_minutes: 600 },
      { ...pinned, shift_assignment_id: randomUUID() },
      { ...pinned, post_id: randomUUID() },
    ]) {
      const { error } = await fillDay(staff.ops_manager.client, owner.orgId, line, changed);
      expect(error?.code, JSON.stringify(changed)).toBe("MLTF1");
    }
    await untouched(line.id);
  });

  it("refuses a day in a posted pay period", async () => {
    const { line } = await missingClockOut(owner.orgId, owner.client, POSTED_DAY);
    const { error } = await fillDay(staff.ops_manager.client, owner.orgId, line);
    expect(error?.code).toBe("MLTF2");
    await untouched(line.id);
  });

  it("refuses a role other than owner, hr and ops_manager, and hr for a day not theirs", async () => {
    const { line } = await missingClockOut(owner.orgId, owner.client);
    for (const role of ["admin", "finance", "line_manager"] as const) {
      const { error } = await fillDay(staff[role].client, owner.orgId, line);
      expect(error?.code, role).toBe("42501");
    }
    // hr is allowed the card, but decides only their reportees' days.
    const hr = await fillDay(staff.hr.client, owner.orgId, line);
    expect(hr.error?.code).toBe("42501");
    const anon = await fillDay(anonClient(), owner.orgId, line);
    expect(anon.error).not.toBeNull();
    await untouched(line.id);
  });

  it("refuses another customer company's day", async () => {
    const { line } = await missingClockOut(owner.orgId, owner.client);
    // Their own company, our day: not found. Our company: not their role.
    const theirs = await fillDay(other.client, other.orgId, line);
    expect(theirs.error?.code).toBe("P0002");
    const ours = await fillDay(other.client, owner.orgId, line);
    expect(ours.error?.code).toBe("42501");
    await untouched(line.id);
  });

  it("refuses to fill or approve as clean a day with no clock-in: a no-show (owner, 3 Dec 2026)", async () => {
    const { line } = await missingClockOut(owner.orgId, owner.client, DAY, { noClockIn: true });
    const { error } = await fillDay(staff.ops_manager.client, owner.orgId, line);
    expect(error?.code).toBe("MLTF3");
    const clean = await staff.ops_manager.client.rpc("lira_fill_approve_day", {
      p_organisation_id: owner.orgId,
      p_line_id: line.id,
      p_kind: "clean",
      p_minutes: line.worked_minutes,
      p_pinned: pinnedOf(line),
      p_reason: FILL_REASON,
      p_approve_reason: APPROVE_REASON,
    });
    expect(clean.error?.code).toBe("MLTF3");
    await untouched(line.id);
  });

  it("rolls the correction back when the approval refuses in the same call", async () => {
    // A shift still running: the correction is allowed, the approval refuses (MLTA3).
    const now = Date.now();
    const starts = new Date(now - 2 * 3_600_000);
    const ends = new Date(now + 2 * 3_600_000);
    const day = starts.toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
    const { line } = await missingClockOut(owner.orgId, owner.client, day, {
      running: { starts, ends },
    });
    expect(line.in_punch_id).not.toBeNull();
    const { error } = await fillDay(staff.ops_manager.client, owner.orgId, line);
    expect(error?.code).toBe("MLTA3");
    await untouched(line.id);
  });

  it("refuses a fill past the rostered minutes and a clean day with other minutes", async () => {
    const { line } = await missingClockOut(owner.orgId, owner.client);
    const past = await staff.ops_manager.client.rpc("lira_fill_approve_day", {
      p_organisation_id: owner.orgId,
      p_line_id: line.id,
      p_kind: "fill",
      p_minutes: line.scheduled_minutes + 60,
      p_pinned: pinnedOf(line),
      p_reason: FILL_REASON,
      p_approve_reason: APPROVE_REASON,
    });
    expect(past.error?.code).toBe("MLTF3");
    const clean = await staff.ops_manager.client.rpc("lira_fill_approve_day", {
      p_organisation_id: owner.orgId,
      p_line_id: line.id,
      p_kind: "clean",
      p_minutes: line.scheduled_minutes,
      p_pinned: pinnedOf(line),
      p_reason: FILL_REASON,
      p_approve_reason: APPROVE_REASON,
    });
    expect(clean.error?.code).toBe("MLTF3");
    await untouched(line.id);
  });
});

describe("lira_fill_approve_day: the adjust-day card (owner, 3 Dec 2026)", () => {
  let lm: TestUser;
  let lmMembership: string;
  const ADJUST_REASON = "Was on post, phone battery was flat (via Lira)";

  beforeAll(async () => {
    lm = await createTestUser("lira-rt-lm-adjust");
    const { data, error } = await admin
      .from("memberships")
      .insert({ organisation_id: owner.orgId, user_id: lm.id, role: "line_manager" })
      .select("id")
      .single();
    expect(error).toBeNull();
    lmMembership = data!.id;
  });

  const adjust = (
    client: Client,
    line: FillLine,
    kind: "adjust" | "adjust_approve",
    pinned = pinnedOf(line),
  ) =>
    client.rpc("lira_fill_approve_day", {
      p_organisation_id: owner.orgId,
      p_line_id: line.id,
      p_kind: kind,
      p_minutes: line.scheduled_minutes,
      p_pinned: pinned,
      p_reason: ADJUST_REASON,
      p_approve_reason: APPROVE_REASON,
    });

  it("lets a line manager set their reportee's no-show to the rostered minutes, still pending", async () => {
    const { line } = await missingClockOut(owner.orgId, owner.client, DAY, {
      noClockIn: true,
      lineManagerMembershipId: lmMembership,
    });
    const { data, error } = await adjust(lm.client, line, "adjust");
    expect(error).toBeNull();
    expect(data).toMatchObject({ filled: true, approved: false, worked_minutes: 720 });
    const { rows } = await db.query<{
      status: string;
      worked_minutes: number;
      reason: string;
      actor_id: string;
    }>(
      `select l.status, l.worked_minutes, c.reason, c.actor_id
       from public.timesheet_lines l join public.timesheet_corrections c on c.line_id = l.id
       where l.id = $1`,
      [line.id],
    );
    expect(rows).toEqual([
      { status: "pending", worked_minutes: 720, reason: ADJUST_REASON, actor_id: lm.id },
    ]);
  });

  it("approves too only for adjust_approve", async () => {
    const { line } = await missingClockOut(owner.orgId, owner.client, DAY, {
      noClockIn: true,
      lineManagerMembershipId: lmMembership,
    });
    const { error } = await adjust(lm.client, line, "adjust_approve");
    expect(error).toBeNull();
    const { rows } = await db.query<{ status: string }>(
      "select status from public.timesheet_lines where id = $1",
      [line.id],
    );
    expect(rows[0]!.status).toBe("approved");
  });

  it("refuses a line manager for a day not their reportee's, and finance", async () => {
    const { line } = await missingClockOut(owner.orgId, owner.client, DAY, { noClockIn: true });
    expect((await adjust(lm.client, line, "adjust")).error?.code).toBe("42501");
    expect((await adjust(staff.finance.client, line, "adjust")).error?.code).toBe("42501");
    await untouched(line.id);
  });

  it("refuses the person's own day", async () => {
    // The line manager's own worker record.
    const own = await addFillWorker(owner.orgId);
    await seedRaw("update public.memberships set worker_id = $1 where id = $2", [
      own,
      lmMembership,
    ]);
    try {
      const { line } = await missingClockOut(owner.orgId, owner.client, DAY, {
        noClockIn: true,
        workerId: own,
      });
      expect((await adjust(lm.client, line, "adjust")).error?.code).toBe("MLTS1");
      await untouched(line.id);
    } finally {
      await seedRaw("update public.memberships set worker_id = null where id = $1", [lmMembership]);
    }
  });

  it("refuses a posted pay period and a day changed since the card", async () => {
    const posted = await missingClockOut(owner.orgId, owner.client, POSTED_DAY, {
      noClockIn: true,
      lineManagerMembershipId: lmMembership,
    });
    expect((await adjust(lm.client, posted.line, "adjust")).error?.code).toBe("MLTF2");
    await untouched(posted.line.id);

    const moved = await missingClockOut(owner.orgId, owner.client, DAY, {
      noClockIn: true,
      lineManagerMembershipId: lmMembership,
    });
    // The clock-in syncs after the card was made.
    await punchAt(
      owner.orgId,
      moved.siteId,
      moved.workerId,
      moved.assignment,
      "in",
      at(DAY, "07:00"),
    );
    expect((await adjust(lm.client, moved.line, "adjust")).error?.code).toBe("MLTF1");
    await untouched(moved.line.id);
  });

  it("lets a line manager see posted dates for the card, and not another company's", async () => {
    // The line_manager role is enough (private.is_line_manager_in), reportees or not.
    const { data, error } = await postedDays(lm.client, owner.orgId, "2026-10-18", "2026-10-20");
    expect(error).toBeNull();
    expect(data).toEqual(["2026-10-18", "2026-10-19"]);
    const outsider = await postedDays(lm.client, other.orgId, "2026-10-18", "2026-10-20");
    expect(outsider.error?.code).toBe("42501");
  });
});

// Role parity HR (money review M1 and L1 of PR #147): the one-day approve and reject cards and
// the leave cards check paid pay periods through loadPostedDays, as the person.
describe("role parity HR: the cards' paid-period check", () => {
  it("finds a day of the approved run as HR, so the day cards refuse it", async () => {
    const ctx = { supabase: staff.hr.client, organisationId: owner.orgId } as never;
    expect([...(await loadPostedDays(ctx, "2026-10-19", "2026-10-19"))!]).toEqual(["2026-10-19"]);
    expect([...(await loadPostedDays(ctx, "2026-10-20", "2026-10-20"))!]).toEqual([]);
  });

  it("cuts a long leave to the first 63 days instead of failing", async () => {
    const ctx = { supabase: owner.client, organisationId: owner.orgId } as never;
    const posted = await loadPostedDays(ctx, "2026-10-01", "2027-03-31");
    expect(posted).not.toBeNull();
    expect(posted!.has("2026-10-19")).toBe(true);
  });

  it("gives null to a role that can't ask, and nothing of another company", async () => {
    const finance = { supabase: staff.finance.client, organisationId: owner.orgId } as never;
    expect(await loadPostedDays(finance, "2026-10-19", "2026-10-19")).toBeNull();
    const outsider = { supabase: other.client, organisationId: other.orgId } as never;
    expect([...(await loadPostedDays(outsider, "2026-10-19", "2026-10-19"))!]).toEqual([]);
  });
});
