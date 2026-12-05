/**
 * Slice TS.1 (owner's plan, 5 Dec 2026): "Adjust hours" on many days, and the clock pair check.
 *
 * - public.bulk_adjust_timesheet_lines adjusts up to 500 days with one reason: times of day on
 *   each day's own date in the company's zone (a clock-out earlier than the clock-in is the next
 *   day), or worked and overtime minutes. Each day goes through the single correction's checks;
 *   a day that fails one is skipped with a code and nothing of it is saved.
 * - Scope is TIMESHEET_CORRECTORS: owner, admin and ops_manager adjust anyone's day; hr,
 *   finance and a line manager only their reportees'. A day the caller can't read is
 *   "not_found" with no name; hr reads every day, so another's is "not_yours". Nobody adjusts
 *   their own day; decided and posted days are skipped.
 * - A dry run saves nothing. "Also approve" approves through approve_timesheet_line.
 * - MLTS5: a clock-out at or before the clock-in is refused, for one day
 *   (add_timesheet_correction, add_timesheet_clock_times) and in bulk.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

import { SHA, seedPayrollRun } from "./helpers/payroll";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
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
let siteId: string;
const staff = {} as Record<Role, TestUser>;
const membership = {} as Record<Role, string>;

const CENTRE = "SRID=4326;POINT(3.3611 6.4474)";
const DAY = addDays(lagosToday(), -3);
/** In October's period (20 Sep to 19 Oct 2026), which the run below posts. */
const POSTED_DAY = "2026-10-05";
const REASON = "Gate book shows the times";
const at = (day: string, time: string) => new Date(`${day}T${time}:00+01:00`);

let counter = 0;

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

async function addWorker(lineManagerMembershipId: string | null = null): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `TBA-${String(counter).padStart(4, "0")}-${randomUUID().slice(0, 4)}`,
      first_name: "Musa",
      last_name: `Bello ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      line_manager_membership_id: lineManagerMembershipId,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

/** A manned-post shift on `day` for the worker (07:00 to 19:00 unless given), triggers off. */
async function rostered(workerId: string, day: string, starts?: Date, ends?: Date) {
  const [contract, post, shift, assignment] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  const s = starts ?? at(day, "07:00");
  const e = ends ?? at(day, "19:00");
  await seedRaw(
    `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
     values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
    [contract, owner.orgId, randomUUID(), `TBA-${contract.slice(0, 8)}`],
  );
  await seedRaw(
    `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
     values ($1, $2, $3, $4, $5, 'Guard', 'Day', 'shift', $6)`,
    [post, owner.orgId, contract, siteId, `Gate ${post.slice(0, 6)}`, day],
  );
  await seedRaw(
    `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
    [shift, owner.orgId, post, contract, siteId, day, s, e],
  );
  await seedRaw(
    `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
    [assignment, owner.orgId, shift, siteId, day, workerId, s, e],
  );
  return assignment;
}

async function punchAt(workerId: string, assignment: string, kind: "in" | "out", when: Date) {
  await db.query(
    `insert into public.punches (id, organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
       shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
       clock_drift_seconds, geofence_result, flags, payload_hash, created_at)
     values (gen_random_uuid(), $1, $2, $3, 'self', $4, $5, $6, $7, $8, $8, $8, 'elapsed', 0,
       'inside', '{}', md5(gen_random_uuid()::text), $8)`,
    [owner.orgId, workerId, kind, randomUUID(), randomUUID(), assignment, siteId, when],
  );
}

interface Line {
  id: string;
  status: string;
  worked_minutes: number;
  ot_minutes: number;
}

/** A pending day with a clock-in and no clock-out, refreshed as the owner. */
async function dayMissingOut(
  options: { workerId?: string; lm?: string | null; day?: string; starts?: Date; ends?: Date } = {},
): Promise<{ line: Line; workerId: string }> {
  const day = options.day ?? DAY;
  const workerId = options.workerId ?? (await addWorker(options.lm ?? null));
  const assignment = await rostered(workerId, day, options.starts, options.ends);
  await punchAt(
    workerId,
    assignment,
    "in",
    new Date((options.starts ?? at(day, "07:00")).getTime() + 120_000),
  );
  const refreshed = await owner.client.rpc("refresh_timesheet_lines", {
    p_organisation_id: owner.orgId,
    p_from: day,
    p_to: day,
  });
  expect(refreshed.error).toBeNull();
  const { rows } = await db.query<Line>(
    "select id, status, worked_minutes, ot_minutes from public.timesheet_lines where shift_assignment_id = $1",
    [assignment],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]!.status).toBe("pending");
  return { line: rows[0]!, workerId };
}

const bulk = (
  client: Client,
  ids: string[],
  args: Partial<{
    mode: string;
    clockIn: string;
    clockOut: string;
    minutes: number;
    otMinutes: number;
    approve: boolean;
    dryRun: boolean;
    reason: string;
    orgId: string;
  }> = {},
) => {
  const mode = args.mode ?? "times";
  return client.rpc("bulk_adjust_timesheet_lines", {
    p_organisation_id: args.orgId ?? owner.orgId,
    p_line_ids: ids,
    p_mode: mode,
    p_reason: args.reason ?? REASON,
    ...(mode === "times"
      ? { p_clock_in: args.clockIn ?? "07:00", p_clock_out: args.clockOut ?? "19:00" }
      : { p_minutes: args.minutes ?? 720, p_ot_minutes: args.otMinutes ?? 0 }),
    p_approve: args.approve ?? false,
    p_dry_run: args.dryRun ?? false,
  });
};

interface BulkResult {
  dry_run: boolean;
  done: {
    line_id: string;
    worker_name: string;
    before: { worked_minutes: number };
    after: { worked_minutes: number; ot_minutes: number };
    approved: boolean;
    approve_code: string | null;
  }[];
  skipped: { line_id: string; code: string; worker_name?: string | null }[];
}

const codeOf = (r: BulkResult, lineId: string) =>
  r.skipped.find((s) => s.line_id === lineId)?.code ?? null;

async function corrections(lineId: string) {
  const { rows } = await db.query<{ kind: string; corrected_at: Date | null; reason: string }>(
    "select kind, corrected_at, reason from public.timesheet_corrections where line_id = $1 order by kind",
    [lineId],
  );
  return rows;
}

async function lineNow(lineId: string) {
  const { rows } = await db.query<Line>(
    "select id, status, worked_minutes, ot_minutes from public.timesheet_lines where id = $1",
    [lineId],
  );
  return rows[0]!;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("ts1-owner", "Bulk Adjust Org");
  other = await createTenantUser("ts1-other", "Bulk Adjust Other Org");
  for (const role of ["admin", "hr", "finance", "ops_manager", "line_manager"] as const) {
    staff[role] = await createTestUser(`ts1-${role}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[role].id,
      role,
    });
    expect(error).toBeNull();
    const { rows } = await db.query<{ id: string }>(
      "select id from public.memberships where user_id = $1 and organisation_id = $2",
      [staff[role].id, owner.orgId],
    );
    membership[role] = rows[0]!.id;
  }
  const { data: clientId, error } = await admin.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Bulk adjust client",
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@client.example",
  });
  expect(error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({
      organisation_id: owner.orgId,
      client_id: clientId!,
      name: "Bulk adjust site",
      centre: CENTRE,
    } as never)
    .select("id")
    .single();
  expect(site.error).toBeNull();
  siteId = site.data!.id;

  // October prepared, submitted and approved: its days are posted.
  const run = await seedPayrollRun(admin, owner, { submit: true });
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

describe("bulk_adjust_timesheet_lines: times of day", () => {
  it("previews without saving anything", async () => {
    const { line } = await dayMissingOut();
    const { data, error } = await bulk(owner.client, [line.id], { dryRun: true });
    expect(error).toBeNull();
    const result = data as unknown as BulkResult;
    expect(result.dry_run).toBe(true);
    expect(result.done).toHaveLength(1);
    expect(result.done[0]!.after.worked_minutes).toBe(720);
    expect(await corrections(line.id)).toEqual([]);
    expect((await lineNow(line.id)).worked_minutes).toBe(line.worked_minutes);
  });

  it("sets both times on the day's own date, with a reason and an audit row", async () => {
    const { line } = await dayMissingOut();
    const { data, error } = await bulk(staff.ops_manager.client, [line.id]);
    expect(error).toBeNull();
    expect((data as unknown as BulkResult).done).toHaveLength(1);
    const rows = await corrections(line.id);
    expect(rows.map((r) => [r.kind, r.corrected_at?.toISOString(), r.reason])).toEqual([
      ["set_clock_in", at(DAY, "07:00").toISOString(), REASON],
      ["set_clock_out", at(DAY, "19:00").toISOString(), REASON],
    ]);
    expect(await lineNow(line.id)).toMatchObject({ status: "pending", worked_minutes: 720 });
    const audit = await db.query<{ n: string }>(
      `select count(*)::text as n from public.audit_log
       where organisation_id = $1 and action = 'timesheet.bulk_adjusted' and reason = $2`,
      [owner.orgId, REASON],
    );
    expect(Number(audit.rows[0]!.n)).toBeGreaterThan(0);
  });

  it("puts a clock-out earlier than the clock-in on the next day", async () => {
    const { line } = await dayMissingOut({
      starts: at(DAY, "19:00"),
      ends: at(addDays(DAY, 1), "07:00"),
    });
    const { error } = await bulk(owner.client, [line.id], { clockIn: "19:00", clockOut: "07:00" });
    expect(error).toBeNull();
    const out = (await corrections(line.id)).find((r) => r.kind === "set_clock_out");
    expect(out?.corrected_at?.toISOString()).toBe(at(addDays(DAY, 1), "07:00").toISOString());
    expect((await lineNow(line.id)).worked_minutes).toBe(720);
  });

  it("skips a day whose minutes were set, a decided day and a posted day", async () => {
    const minutesSet = await dayMissingOut();
    const set = await owner.client.rpc("add_timesheet_correction", {
      p_organisation_id: owner.orgId,
      p_line_id: minutesSet.line.id,
      p_kind: "set_minutes",
      p_minutes: 600,
      p_ot_minutes: 0,
      p_reason: REASON,
    });
    expect(set.error).toBeNull();
    const decided = await dayMissingOut();
    await seedRaw("update public.timesheet_lines set status = 'approved' where id = $1", [
      decided.line.id,
    ]);
    const posted = await dayMissingOut({ day: POSTED_DAY });
    const { data, error } = await bulk(owner.client, [
      minutesSet.line.id,
      decided.line.id,
      posted.line.id,
    ]);
    expect(error).toBeNull();
    const result = data as unknown as BulkResult;
    expect(result.done).toEqual([]);
    expect(codeOf(result, minutesSet.line.id)).toBe("minutes_set");
    expect(codeOf(result, decided.line.id)).toBe("decided");
    expect(codeOf(result, posted.line.id)).toBe("posted");
    expect(await corrections(posted.line.id)).toEqual([]);
  });

  it("refuses equal times, 24:00, a bad reason and another company", async () => {
    const { line } = await dayMissingOut();
    const equal = await bulk(owner.client, [line.id], { clockIn: "07:00", clockOut: "07:00" });
    expect(equal.error?.code).toBe("MLTS5");
    const midnight = await bulk(owner.client, [line.id], { clockIn: "07:00", clockOut: "24:00" });
    expect(midnight.error?.code).toBe("MLTS3");
    const reason = await bulk(owner.client, [line.id], { reason: "see https://x.example" });
    expect(reason.error?.code).toBe("MLTS4");
    const outsider = await bulk(other.client, [line.id]);
    expect(outsider.error?.code).toBe("42501");
    const theirOrg = await bulk(other.client, [line.id], { orgId: other.orgId });
    expect(theirOrg.error).toBeNull();
    expect(codeOf(theirOrg.data as unknown as BulkResult, line.id)).toBe("not_found");
    const anon = await bulk(anonClient(), [line.id]);
    expect(anon.error).not.toBeNull();
    expect(await corrections(line.id)).toEqual([]);
  });
});

describe("bulk_adjust_timesheet_lines: minutes and approval", () => {
  it("sets worked and overtime minutes, at most 24 hours together", async () => {
    const { line } = await dayMissingOut();
    const over = await bulk(owner.client, [line.id], {
      mode: "minutes",
      minutes: 1200,
      otMinutes: 300,
    });
    expect(over.error?.code).toBe("MLTS3");
    const { error } = await bulk(owner.client, [line.id], {
      mode: "minutes",
      minutes: 720,
      otMinutes: 60,
    });
    expect(error).toBeNull();
    expect(await lineNow(line.id)).toMatchObject({ worked_minutes: 720, ot_minutes: 60 });
  });

  it("approves only when asked", async () => {
    const { line } = await dayMissingOut();
    const { data, error } = await bulk(owner.client, [line.id], { approve: true });
    expect(error).toBeNull();
    expect((data as unknown as BulkResult).done[0]).toMatchObject({ approved: true });
    expect((await lineNow(line.id)).status).toBe("approved");
  });
});

describe("bulk_adjust_timesheet_lines: who adjusts whose days", () => {
  it("lets owner and admin adjust anyone's day", async () => {
    for (const client of [owner.client, staff.admin.client]) {
      const { line } = await dayMissingOut();
      const { data, error } = await bulk(client, [line.id], { dryRun: true });
      expect(error).toBeNull();
      expect((data as unknown as BulkResult).done).toHaveLength(1);
    }
  });

  it("limits hr, finance and a line manager to their reportees", async () => {
    for (const role of ["hr", "finance", "line_manager"] as const) {
      const mine = await dayMissingOut({ lm: membership[role] });
      const theirs = await dayMissingOut();
      const { data, error } = await bulk(staff[role].client, [mine.line.id, theirs.line.id]);
      expect(error, role).toBeNull();
      const result = data as unknown as BulkResult;
      expect(
        result.done.map((d) => d.line_id),
        role,
      ).toEqual([mine.line.id]);
      // hr reads every day on the screen; finance and a line manager don't see the others.
      expect(codeOf(result, theirs.line.id), role).toBe(role === "hr" ? "not_yours" : "not_found");
      const hidden = result.skipped.find((s) => s.line_id === theirs.line.id);
      if (role !== "hr") expect(hidden?.worker_name ?? null, role).toBeNull();
      expect(await corrections(theirs.line.id), role).toEqual([]);
    }
  });

  it("never adjusts the person's own day", async () => {
    const workerId = await addWorker();
    await seedRaw(
      "update public.memberships set worker_id = $1 where user_id = $2 and organisation_id = $3",
      [workerId, staff.ops_manager.id, owner.orgId],
    );
    try {
      const { line } = await dayMissingOut({ workerId });
      const { data, error } = await bulk(staff.ops_manager.client, [line.id]);
      expect(error).toBeNull();
      expect(codeOf(data as unknown as BulkResult, line.id)).toBe("own");
      expect(await corrections(line.id)).toEqual([]);
    } finally {
      await seedRaw(
        "update public.memberships set worker_id = null where user_id = $1 and organisation_id = $2",
        [staff.ops_manager.id, owner.orgId],
      );
    }
  });

  it("refuses a role with no reportees outright", async () => {
    const hrOnly = await createTestUser("ts1-hr-no-team");
    const { error: seeded } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: hrOnly.id,
      role: "hr",
    });
    expect(seeded).toBeNull();
    const { line } = await dayMissingOut();
    const { error } = await bulk(hrOnly.client, [line.id]);
    expect(error?.code).toBe("42501");
  });
});

describe("MLTS5: a clock-out at or before the clock-in (one day)", () => {
  it("refuses a single clock-out before the day's clock-in", async () => {
    const { line } = await dayMissingOut();
    const res = await owner.client.rpc("add_timesheet_correction", {
      p_organisation_id: owner.orgId,
      p_line_id: line.id,
      p_kind: "set_clock_out",
      p_corrected_at: at(DAY, "06:00").toISOString(),
      p_reason: REASON,
    });
    expect(res.error?.code).toBe("MLTS5");
    expect(await corrections(line.id)).toEqual([]);
  });

  it("sets both times in one call, refusing an out at or before the in", async () => {
    const { line } = await dayMissingOut();
    const both = (inAt: Date, outAt: Date) =>
      owner.client.rpc("add_timesheet_clock_times", {
        p_organisation_id: owner.orgId,
        p_line_id: line.id,
        p_in_at: inAt.toISOString(),
        p_out_at: outAt.toISOString(),
        p_reason: REASON,
      });
    expect((await both(at(DAY, "19:00"), at(DAY, "19:00"))).error?.code).toBe("MLTS5");
    expect((await both(at(DAY, "19:00"), at(DAY, "07:00"))).error?.code).toBe("MLTS5");
    expect(await corrections(line.id)).toEqual([]);
    const ok = await both(at(DAY, "07:00"), at(DAY, "18:00"));
    expect(ok.error).toBeNull();
    expect((await corrections(line.id)).map((r) => r.kind)).toEqual([
      "set_clock_in",
      "set_clock_out",
    ]);
    expect((await lineNow(line.id)).worked_minutes).toBe(660);
  });
});
