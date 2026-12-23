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

async function punchAt(
  workerId: string,
  assignment: string,
  kind: "in" | "out",
  when: Date,
  flags: string[] = [],
) {
  await db.query(
    `insert into public.punches (id, organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
       shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
       clock_drift_seconds, geofence_result, flags, payload_hash, created_at)
     values (gen_random_uuid(), $1, $2, $3, 'self', $4, $5, $6, $7, $8, $8, $8, 'elapsed', 0,
       'inside', $9, md5(gen_random_uuid()::text), $8)`,
    [owner.orgId, workerId, kind, randomUUID(), randomUUID(), assignment, siteId, when, flags],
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
  options: {
    workerId?: string;
    lm?: string | null;
    day?: string;
    starts?: Date;
    ends?: Date;
    inFlags?: string[];
  } = {},
): Promise<{ line: Line; workerId: string }> {
  const day = options.day ?? DAY;
  const workerId = options.workerId ?? (await addWorker(options.lm ?? null));
  const assignment = await rostered(workerId, day, options.starts, options.ends);
  await punchAt(
    workerId,
    assignment,
    "in",
    new Date((options.starts ?? at(day, "07:00")).getTime() + 120_000),
    options.inFlags ?? [],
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
    run_in_review: boolean;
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
    const { data, error } = await bulk(owner.client, [minutesSet.line.id, decided.line.id]);
    expect(error).toBeNull();
    const result = data as unknown as BulkResult;
    expect(result.done).toEqual([]);
    expect(codeOf(result, minutesSet.line.id)).toBe("minutes_set");
    expect(codeOf(result, decided.line.id)).toBe("decided");
    // The posted day is in October, so it goes on its own call: it can be more than 62 days
    // from the days made today, which the bulk call refuses (22023).
    const posted = await dayMissingOut({ day: POSTED_DAY });
    const second = await bulk(owner.client, [posted.line.id]);
    expect(second.error).toBeNull();
    const postedResult = second.data as unknown as BulkResult;
    expect(postedResult.done).toEqual([]);
    expect(codeOf(postedResult, posted.line.id)).toBe("posted");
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

// ---------------------------------------------------------------------------------------------
// Review fixes (5 Dec 2026)
// ---------------------------------------------------------------------------------------------

interface FullLine {
  status: string;
  scheduled_minutes: number;
  worked_minutes: number;
  late_minutes: number;
  early_minutes: number;
  ot_minutes: number;
  exceptions: string[];
  work_unit_id: string | null;
}

async function fullLine(lineId: string) {
  const { rows } = await db.query<FullLine>(
    `select status, scheduled_minutes, worked_minutes, late_minutes, early_minutes, ot_minutes,
       exceptions, work_unit_id
     from public.timesheet_lines where id = $1`,
    [lineId],
  );
  return rows[0]!;
}

async function unitsOf(lineId: string) {
  const { rows } = await db.query<{
    billable: boolean;
    quantity_minutes: number;
    ot_minutes: number;
    unit: string;
  }>(
    `select billable, quantity_minutes, ot_minutes, unit from public.work_units
     where timesheet_line_id = $1 and status <> 'cancelled'`,
    [lineId],
  );
  return rows;
}

async function decisionsOf(lineId: string) {
  const { rows } = await db.query<{ n: number }>(
    "select count(*)::int as n from public.timesheet_decisions where line_id = $1",
    [lineId],
  );
  return rows[0]!.n;
}

const pick = (l: FullLine) => ({
  status: l.status,
  scheduled_minutes: l.scheduled_minutes,
  worked_minutes: l.worked_minutes,
  late_minutes: l.late_minutes,
  early_minutes: l.early_minutes,
  ot_minutes: l.ot_minutes,
  exceptions: [...l.exceptions].sort(),
});

describe("review fixes: approval (money M1, M2)", () => {
  it("corrects a disputed or needs-review day but never approves it", async () => {
    const disputed = await dayMissingOut();
    await seedRaw("update public.timesheet_lines set status = 'disputed' where id = $1", [
      disputed.line.id,
    ]);
    const review = await dayMissingOut({ inFlags: ["delayed"] });
    const { data, error } = await bulk(owner.client, [disputed.line.id, review.line.id], {
      mode: "minutes",
      minutes: 720,
      approve: true,
    });
    expect(error).toBeNull();
    const done = Object.fromEntries(
      (data as unknown as BulkResult).done.map((d) => [d.line_id, d]),
    );
    expect(done[disputed.line.id]).toMatchObject({ approved: false, approve_code: "disputed" });
    expect(done[review.line.id]).toMatchObject({ approved: false, approve_code: "needs_review" });
    expect(await lineNow(disputed.line.id)).toMatchObject({
      status: "disputed",
      worked_minutes: 720,
    });
    expect(await lineNow(review.line.id)).toMatchObject({ status: "pending", worked_minutes: 720 });
    expect(await decisionsOf(disputed.line.id)).toBe(0);
    expect(await decisionsOf(review.line.id)).toBe(0);
  });

  it("approves into exactly one Work Unit, as the single approval does", async () => {
    const single = await dayMissingOut();
    const corrected = await owner.client.rpc("add_timesheet_correction", {
      p_organisation_id: owner.orgId,
      p_line_id: single.line.id,
      p_kind: "set_minutes",
      p_minutes: 700,
      p_ot_minutes: 30,
      p_reason: REASON,
    });
    expect(corrected.error).toBeNull();
    const approved = await owner.client.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: single.line.id,
    });
    expect(approved.error).toBeNull();

    const many = await dayMissingOut();
    const { error } = await bulk(owner.client, [many.line.id], {
      mode: "minutes",
      minutes: 700,
      otMinutes: 30,
      approve: true,
    });
    expect(error).toBeNull();

    const [a, b] = [await unitsOf(single.line.id), await unitsOf(many.line.id)];
    expect(b).toHaveLength(a.length);
    expect(b).toEqual(a);
    expect(pick(await fullLine(many.line.id))).toEqual(pick(await fullLine(single.line.id)));
    expect(await decisionsOf(many.line.id)).toBe(1);

    // A repeat of the same confirm decides nothing again and makes no second Work Unit.
    const again = await bulk(owner.client, [many.line.id], {
      mode: "minutes",
      minutes: 700,
      otMinutes: 30,
      approve: true,
    });
    expect(again.error).toBeNull();
    const result = again.data as unknown as BulkResult;
    expect(result.done).toEqual([]);
    expect(codeOf(result, many.line.id)).toBe("decided");
    expect(await decisionsOf(many.line.id)).toBe(1);
    expect(await unitsOf(many.line.id)).toHaveLength(b.length);
  });

  it("skips a day already as asked, adding no rows (money L1)", async () => {
    const { line } = await dayMissingOut();
    expect((await bulk(owner.client, [line.id])).error).toBeNull();
    const before = (await corrections(line.id)).length;
    const again = await bulk(owner.client, [line.id]);
    expect(again.error).toBeNull();
    expect(codeOf(again.data as unknown as BulkResult, line.id)).toBe("unchanged");
    expect(await corrections(line.id)).toHaveLength(before);

    const minutes = await dayMissingOut();
    const args = { mode: "minutes", minutes: 600, otMinutes: 15 } as const;
    expect((await bulk(owner.client, [minutes.line.id], args)).error).toBeNull();
    const repeat = await bulk(owner.client, [minutes.line.id], args);
    expect(codeOf(repeat.data as unknown as BulkResult, minutes.line.id)).toBe("unchanged");
    expect(await corrections(minutes.line.id)).toHaveLength(1);
  });
});

describe("review fixes: the same minutes as one day at a time (money M2)", () => {
  async function pair(starts?: Date, ends?: Date) {
    const single = await dayMissingOut({ starts, ends });
    const many = await dayMissingOut({ starts, ends });
    return { single: single.line.id, many: many.line.id };
  }

  it("matches the single path on a late-within-grace day with overtime", async () => {
    const { single, many } = await pair();
    const one = await owner.client.rpc("add_timesheet_clock_times", {
      p_organisation_id: owner.orgId,
      p_line_id: single,
      p_in_at: at(DAY, "07:04").toISOString(),
      p_out_at: at(DAY, "20:10").toISOString(),
      p_reason: REASON,
    });
    expect(one.error).toBeNull();
    const all = await bulk(owner.client, [many], { clockIn: "07:04", clockOut: "20:10" });
    expect(all.error).toBeNull();
    const [a, b] = [await fullLine(single), await fullLine(many)];
    expect(pick(b)).toEqual(pick(a));
    expect(a.ot_minutes).toBeGreaterThan(0);
  });

  it("matches the single path on a night shift, with each side corrected on its own", async () => {
    const next = addDays(DAY, 1);
    const { single, many } = await pair(at(DAY, "19:00"), at(next, "07:00"));
    for (const [kind, when] of [
      ["set_clock_in", at(DAY, "19:10")],
      ["set_clock_out", at(next, "07:30")],
    ] as const) {
      const res = await owner.client.rpc("add_timesheet_correction", {
        p_organisation_id: owner.orgId,
        p_line_id: single,
        p_kind: kind,
        p_corrected_at: when.toISOString(),
        p_reason: REASON,
      });
      expect(res.error, kind).toBeNull();
    }
    const all = await bulk(owner.client, [many], { clockIn: "19:10", clockOut: "07:30" });
    expect(all.error).toBeNull();
    expect(pick(await fullLine(many))).toEqual(pick(await fullLine(single)));
    expect((await fullLine(many)).worked_minutes).toBeGreaterThan(0);
  });
});

describe("review fixes: running days, runs in review and the range (money M2, L2, L4)", () => {
  it("skips a shift still running", async () => {
    const now = Date.now();
    const starts = new Date(now - 2 * 3_600_000);
    const ends = new Date(now + 2 * 3_600_000);
    const day = lagosToday();
    const { line } = await dayMissingOut({ day, starts, ends });
    const { data, error } = await bulk(owner.client, [line.id], { mode: "minutes", minutes: 240 });
    expect(error).toBeNull();
    expect(codeOf(data as unknown as BulkResult, line.id)).toBe("running");
    expect(await corrections(line.id)).toEqual([]);
  });

  it("adjusts and approves a day whose period's regular run is in review, and says so", async () => {
    // November (20 Oct to 19 Nov 2026) prepared and submitted, not approved: in review.
    const created = await owner.client.rpc("create_payroll_run", {
      p_organisation_id: owner.orgId,
      p_period_start: "2026-10-20",
    });
    expect(created.error).toBeNull();
    await seedRaw(
      `update public.payroll_runs
       set status = 'review', submitted_at = now(), submitted_by = $2
       where id = $1`,
      [created.data!, owner.id],
    );
    const { line } = await dayMissingOut({ day: "2026-11-05" });
    // The cycle after it, which has no run: both days are fixed, so they stay 30 days apart.
    const other = await dayMissingOut({ day: "2026-12-05" });
    const { data, error } = await bulk(owner.client, [line.id, other.line.id], {
      mode: "minutes",
      minutes: 720,
      approve: true,
    });
    expect(error).toBeNull();
    const done = Object.fromEntries(
      (data as unknown as BulkResult).done.map((d) => [d.line_id, d]),
    );
    expect(done[line.id]).toMatchObject({ approved: true, run_in_review: true });
    expect(done[other.line.id]).toMatchObject({ approved: true, run_in_review: false });
  });

  it("refuses days more than 62 days apart", async () => {
    const early = await dayMissingOut({ day: addDays(DAY, -70) });
    const late = await dayMissingOut();
    const { error } = await bulk(owner.client, [early.line.id, late.line.id], { dryRun: true });
    expect(error?.code).toBe("22023");
  });

  it("lists days the caller can't read last, in id order, with no name or date", async () => {
    const mine = await dayMissingOut({ lm: membership.line_manager });
    const hidden = [];
    for (let n = 0; n < 3; n += 1) hidden.push(await dayMissingOut());
    const ids = [...hidden.map((h) => h.line.id), mine.line.id];
    const { data, error } = await bulk(staff.line_manager.client, ids, { dryRun: true });
    expect(error).toBeNull();
    const result = data as unknown as BulkResult;
    expect(result.done.map((d) => d.line_id)).toEqual([mine.line.id]);
    expect(result.skipped).toEqual(
      hidden
        .map((h) => ({ line_id: h.line.id, code: "not_found" }))
        .sort((a, b) => a.line_id.localeCompare(b.line_id)),
    );
  });
});

describe("review fixes: a custom role hiding Timesheets (security L3)", () => {
  const AREAS = [
    "roster",
    "attendance",
    "people",
    "team",
    "leave",
    "payroll",
    "clients",
    "projects",
    "unbilled",
    "invoices",
    "collections",
    "revenue",
    "settings",
  ];
  let member: TestUser;

  beforeAll(async () => {
    const role = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "Ops without timesheets",
      p_packs: ["ops_manager"],
      p_areas: AREAS,
    });
    expect(role.error).toBeNull();
    member = await createTestUser("ts1-no-timesheets");
    const { data: token, error } = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: member.email,
      p_role: "custom",
      p_custom_role_id: role.data!,
    });
    expect(error).toBeNull();
    const accepted = await member.client.rpc("accept_membership_invite", { p_token: token! });
    expect(accepted.error).toBeNull();
  });

  it("refuses bulk, both times at once, the single correction, approve and reject (MLAR1)", async () => {
    const { line } = await dayMissingOut();
    expect((await bulk(member.client, [line.id], { dryRun: true })).error?.code).toBe("MLAR1");
    const both = await member.client.rpc("add_timesheet_clock_times", {
      p_organisation_id: owner.orgId,
      p_line_id: line.id,
      p_in_at: at(DAY, "07:00").toISOString(),
      p_out_at: at(DAY, "19:00").toISOString(),
      p_reason: REASON,
    });
    expect(both.error?.code).toBe("MLAR1");
    const single = await member.client.rpc("add_timesheet_correction", {
      p_organisation_id: owner.orgId,
      p_line_id: line.id,
      p_kind: "set_minutes",
      p_minutes: 600,
      p_ot_minutes: 0,
      p_reason: REASON,
    });
    expect(single.error?.code).toBe("MLAR1");
    const approved = await member.client.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: line.id,
    });
    expect(approved.error?.code).toBe("MLAR1");
    const rejected = await member.client.rpc("reject_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: line.id,
      p_reason: REASON,
    });
    expect(rejected.error?.code).toBe("MLAR1");
    expect(await corrections(line.id)).toEqual([]);
    expect(await decisionsOf(line.id)).toBe(0);
  });
});

describe("chunks of one run (Claude default under the owner's delegation, 5 Dec 2026)", () => {
  it("stores the run id on each chunk's audit row", async () => {
    const runId = randomUUID();
    for (let n = 0; n < 2; n += 1) {
      const { line } = await dayMissingOut();
      const { error } = await owner.client.rpc("bulk_adjust_timesheet_lines", {
        p_organisation_id: owner.orgId,
        p_line_ids: [line.id],
        p_mode: "minutes",
        p_reason: REASON,
        p_minutes: 480,
        p_ot_minutes: 0,
        p_run_id: runId,
      });
      expect(error).toBeNull();
    }
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.audit_log
       where organisation_id = $1 and action = 'timesheet.bulk_adjusted'
         and after ->> 'run_id' = $2`,
      [owner.orgId, runId],
    );
    expect(rows[0]!.n).toBe(2);
  });
});
