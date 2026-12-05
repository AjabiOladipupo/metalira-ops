/**
 * Slice L2.15 (Lira HR cards), against the real database (migration 20261206040000):
 * - private.timesheet_line_is_strictly_clean agrees with isStrictlyCleanLine
 *   (src/lib/timesheets/approval.ts): decision 44, no flags at all; crew days never clean.
 * - approve_clean_timesheet_lines with p_strict checks each day again as it is decided: a day
 *   that is no longer strictly clean (a crew clock-in, a place that isn't inside) is skipped with
 *   `changed` and stays pending; without p_strict the screen's rule is unchanged. The audit row
 *   says strict. Own days are skipped (`own`); a line manager gets `not_found` for a day that
 *   isn't a reportee's.
 * - lira_query_draft_facts (decision 45): owner, HR and super admin only; line managers, ops
 *   managers, Finance and another company refused; never one's own record; late or no-show days
 *   with their site names only, pending or approved, never disputed or rejected.
 *
 * Contracts, posts, shifts and assignments are seeded as the database owner with triggers off for
 * the transaction only, as in tests/rls/timesheet-approval.test.ts.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { isStrictlyCleanLine, type StrictInput } from "@/lib/timesheets/approval";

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

const CENTRE = "SRID=4326;POINT(3.3611 6.4474)";
const DAY = addDays(lagosToday(), -3);
const at = (day: string, time: string) => Date.parse(`${day}T${time}:00+01:00`);

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"hr" | "finance" | "ops" | "lineManager" | "superAdmin", TestUser>;
let lmMembershipId: string;
let site: string;
let counter = 0;

async function addMember(
  user: TestUser,
  role: string,
  workerId: string | null = null,
): Promise<string> {
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role,
    worker_id: workerId,
  });
  expect(error).toBeNull();
  const { rows } = await db.query<{ id: string }>(
    "select id from public.memberships where organisation_id = $1 and user_id = $2",
    [owner.orgId, user.id],
  );
  return rows[0]!.id;
}

async function addSite(orgId: string, name: string): Promise<string> {
  const { data: clientId, error } = await admin.rpc("create_client", {
    p_organisation_id: orgId,
    p_name: `${name} client`,
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@client.example",
  });
  expect(error).toBeNull();
  const row = await admin
    .from("sites")
    .insert({ organisation_id: orgId, client_id: clientId!, name, centre: CENTRE } as never)
    .select("id")
    .single();
  expect(row.error).toBeNull();
  return row.data!.id;
}

async function addWorker(extra: Record<string, unknown> = {}, orgId = owner.orgId) {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `HC-${String(counter).padStart(4, "0")}`,
      first_name: "Amaka",
      last_name: `Udo ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...extra,
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  return (data as { id: string }).id;
}

/**
 * A manned-post contract, a post, a shift and an assignment, triggers off. At an office
 * (`siteId` an office) the post and shift have no contract (slice HO.2).
 */
async function rostered(
  workerId: string,
  day: string,
  startsAt: number,
  endsAt: number,
  options: { siteId?: string; office?: boolean } = {},
) {
  const siteId = options.siteId ?? site;
  const [post, shift, assignment] = [randomUUID(), randomUUID(), randomUUID()];
  const contract = options.office ? null : randomUUID();
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    if (contract) {
      await db.query(
        `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
         values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
        [contract, owner.orgId, randomUUID(), `HC-${contract.slice(0, 8)}`],
      );
    }
    await db.query(
      `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
       values ($1, $2, $3, $4, $5, 'Guard', 'Day', 'shift', $6)`,
      [post, owner.orgId, contract, siteId, `Gate ${post.slice(0, 6)} · Day`, day],
    );
    await db.query(
      `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
      [shift, owner.orgId, post, contract, siteId, day, new Date(startsAt), new Date(endsAt)],
    );
    await db.query(
      `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
      [assignment, owner.orgId, shift, siteId, day, workerId, new Date(startsAt), new Date(endsAt)],
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
  return { assignment };
}

async function punch(
  workerId: string,
  assignmentId: string,
  kind: "in" | "out",
  when: number,
  options: { source?: "self" | "supervisor"; geofence?: string; siteId?: string } = {},
): Promise<string> {
  const id = randomUUID();
  const supervisor = options.source === "supervisor";
  if (supervisor) {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
  }
  try {
    await db.query(
      `insert into public.punches (id, organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
         shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
         clock_drift_seconds, geofence_result, flags, payload_hash, crew_batch_id, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $10, 'elapsed', 0, $11, '{}',
         md5(gen_random_uuid()::text), $12, $10)`,
      [
        id,
        owner.orgId,
        workerId,
        kind,
        options.source ?? "self",
        randomUUID(),
        randomUUID(),
        assignmentId,
        options.siteId ?? site,
        new Date(when),
        options.geofence ?? "inside",
        supervisor ? randomUUID() : null,
      ],
    );
    if (supervisor) await db.query("commit");
  } catch (error) {
    if (supervisor) await db.query("rollback");
    throw error;
  }
  return id;
}

async function refresh(day = DAY) {
  const res = await owner.client.rpc("refresh_timesheet_lines", {
    p_organisation_id: owner.orgId,
    p_from: day,
    p_to: day,
  });
  expect(res.error).toBeNull();
}

async function lineFor(assignmentId: string) {
  const { rows } = await db.query<{ id: string; status: string; exceptions: string[] }>(
    "select id, status, exceptions from public.timesheet_lines where shift_assignment_id = $1",
    [assignmentId],
  );
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

/** A finished 07:00 to 19:00 day on `day`, clocked in at `inAt`, out at 19:00. */
async function workedDay(
  options: {
    worker?: string;
    day?: string;
    inAt?: string;
    source?: "self" | "supervisor";
    siteId?: string;
    office?: boolean;
  } = {},
) {
  const day = options.day ?? DAY;
  const worker = options.worker ?? (await addWorker());
  const r = await rostered(worker, day, at(day, "07:00"), at(day, "19:00"), {
    siteId: options.siteId,
    office: options.office,
  });
  const inId = await punch(worker, r.assignment, "in", at(day, options.inAt ?? "07:00"), {
    source: options.source,
    siteId: options.siteId,
  });
  await punch(worker, r.assignment, "out", at(day, "19:00"), {
    source: options.source,
    siteId: options.siteId,
  });
  await refresh(day);
  return { worker, inId, line: await lineFor(r.assignment) };
}

const approveClean = (client: Client, ids: string[], strict: boolean) =>
  client.rpc("approve_clean_timesheet_lines", {
    p_organisation_id: owner.orgId,
    p_line_ids: ids,
    p_dry_run: false,
    p_strict: strict,
  });

type CleanOut = {
  approved: { line_id: string }[];
  refused: { line_id: string; code: string }[];
};

const facts = (
  client: Client,
  workerId: string,
  kind = "lateness",
  orgId = owner.orgId,
  from = addDays(DAY, -10),
  to = lagosToday(),
) =>
  client.rpc("lira_query_draft_facts", {
    p_organisation_id: orgId,
    p_worker_id: workerId,
    p_kind: kind,
    p_from: from,
    p_to: to,
  });

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("hc-owner", "Lira HR Cards Org");
  other = await createTenantUser("hc-other", "Other HR Cards Org");
  staff.hr = await createTestUser("hc-hr");
  staff.finance = await createTestUser("hc-finance");
  staff.ops = await createTestUser("hc-ops");
  staff.lineManager = await createTestUser("hc-lm");
  staff.superAdmin = await createTestUser("hc-sa");
  await addMember(staff.hr, "hr");
  await addMember(staff.finance, "finance");
  await addMember(staff.ops, "ops_manager");
  await addMember(staff.superAdmin, "super_admin");
  lmMembershipId = await addMember(staff.lineManager, "line_manager");
  site = await addSite(owner.orgId, "Apapa Warehouse 3");
});

afterAll(async () => {
  await db?.end();
});

describe("the strict clean rule (decision 44)", () => {
  it("the SQL twin agrees with isStrictlyCleanLine", async () => {
    const base: StrictInput = {
      status: "pending",
      exceptions: [],
      needsReview: false,
      hasShift: true,
      running: false,
      otMinutes: 0,
      inPunch: { source: "self", geofence: "inside" },
      outPunch: { source: "self", geofence: "inside" },
    };
    const cases: StrictInput[] = [
      base,
      { ...base, status: "approved" },
      { ...base, status: "disputed" },
      { ...base, exceptions: ["late"] },
      { ...base, exceptions: ["supervisor"] },
      { ...base, exceptions: ["no_selfie"] },
      { ...base, needsReview: true },
      { ...base, hasShift: false },
      { ...base, running: true },
      { ...base, otMinutes: 15 },
      { ...base, inPunch: null },
      { ...base, outPunch: null },
      { ...base, inPunch: { source: "supervisor", geofence: "inside" } },
      { ...base, outPunch: { source: "supervisor", geofence: "inside" } },
      { ...base, inPunch: { source: "self", geofence: "near" } },
      { ...base, outPunch: { source: "self", geofence: "outside" } },
      { ...base, outPunch: { source: "self", geofence: null } },
    ];
    for (const c of cases) {
      const { rows } = await db.query<{ clean: boolean }>(
        "select private.timesheet_line_is_strictly_clean($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as clean",
        [
          c.status,
          c.exceptions,
          c.needsReview,
          c.hasShift,
          c.running,
          c.otMinutes,
          c.inPunch?.source ?? null,
          c.inPunch?.geofence ?? null,
          c.outPunch?.source ?? null,
          c.outPunch?.geofence ?? null,
        ],
      );
      expect(rows[0]!.clean, JSON.stringify(c)).toBe(isStrictlyCleanLine(c));
    }
  });

  it("a real clean day is strictly clean; a late day and a crew day are not", async () => {
    const clean = await workedDay();
    const late = await workedDay({ inAt: "07:40" });
    const crew = await workedDay({ source: "supervisor" });
    const strict = async (id: string) =>
      (
        await db.query<{ s: boolean }>(
          "select private.timesheet_line_strictly_clean($1, $2) as s",
          [owner.orgId, id],
        )
      ).rows[0]!.s;
    expect(await strict(clean.line.id)).toBe(true);
    expect(await strict(late.line.id)).toBe(false);
    expect(await strict(crew.line.id)).toBe(false);
  });
});

describe("approve_clean_timesheet_lines with p_strict", () => {
  it("approves strictly clean days and skips a crew day the screen's rule would approve", async () => {
    const clean = await workedDay();
    const crew = await workedDay({ source: "supervisor" });
    const res = await approveClean(staff.ops.client, [clean.line.id, crew.line.id], true);
    expect(res.error).toBeNull();
    const out = res.data as CleanOut;
    expect(out.approved.map((a) => a.line_id)).toEqual([clean.line.id]);
    expect(out.refused).toEqual([
      expect.objectContaining({ line_id: crew.line.id, code: "changed" }),
    ]);
    expect((await lineFor(await assignmentOf(crew.line.id))).status).toBe("pending");
    // The screen's own call (no p_strict) is unchanged: the crew day is clean there.
    const screen = await approveClean(staff.ops.client, [crew.line.id], false);
    expect((screen.data as CleanOut).approved.map((a) => a.line_id)).toEqual([crew.line.id]);
    const { rows } = await db.query<{ after: Record<string, unknown> }>(
      `select after from public.audit_log
       where organisation_id = $1 and action = 'timesheet.clean_approved'
       order by at desc, id desc limit 2`,
      [owner.orgId],
    );
    // The screen's row keeps exactly its keys; only the strict call adds `strict` (review L3).
    expect(Object.keys(rows[0]!.after).sort()).toEqual(["approved", "from", "refused", "to"]);
    expect(rows[1]!.after).toMatchObject({ strict: true });
  });

  it("skips a day that changed after the card (its clock-out moved outside the site)", async () => {
    const d = await workedDay();
    // After the card was made, the day's clock-out is found to be outside the site.
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      "update public.punches set geofence_result = 'outside' where shift_assignment_id = (select shift_assignment_id from public.timesheet_lines where id = $1) and kind = 'out'",
      [d.line.id],
    );
    await db.query("commit");
    const res = await approveClean(owner.client, [d.line.id], true);
    expect(res.error).toBeNull();
    const out = res.data as CleanOut;
    expect(out.approved).toEqual([]);
    expect(out.refused[0]).toMatchObject({ line_id: d.line.id, code: "changed" });
  });

  it("never approves one's own day, and a line manager only their reportees'", async () => {
    const opsSelf = await createTestUser("hc-ops-self");
    const selfWorker = await addWorker();
    await addMember(opsSelf, "ops_manager", selfWorker);
    const own = await workedDay({ worker: selfWorker });
    const res = await approveClean(opsSelf.client, [own.line.id], true);
    expect((res.data as CleanOut).refused[0]).toMatchObject({ code: "own" });

    const reportee = await addWorker({ line_manager_membership_id: lmMembershipId });
    const mine = await workedDay({ worker: reportee });
    const theirs = await workedDay();
    const lm = await approveClean(staff.lineManager.client, [mine.line.id, theirs.line.id], true);
    expect(lm.error).toBeNull();
    const out = lm.data as CleanOut;
    expect(out.approved.map((a) => a.line_id)).toEqual([mine.line.id]);
    expect(out.refused).toEqual([{ line_id: theirs.line.id, code: "not_found" }]);
  });

  it("skips a day in a posted pay period with `posted`; the day stays pending (review L2)", async () => {
    const postedDay = addDays(lagosToday(), -45);
    const d = await workedDay({ day: postedDay });
    // An approved regular run over that one day, committed (the card calls through the API), with
    // the run guard off only while it is inserted.
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query("alter table public.payroll_runs disable trigger payroll_runs_guard");
      await db.query(
        `insert into public.payroll_runs (organisation_id, kind, status, period_start, period_end, pay_date,
           rule_set_id, prepared_by, submitted_at, submitted_by, approved_at, approved_by, inputs_sha256)
         values ($1, 'regular', 'approved', $2, $2, $2, gen_random_uuid(), gen_random_uuid(), now(),
           gen_random_uuid(), now(), gen_random_uuid(), repeat('a', 64))`,
        [owner.orgId, postedDay],
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    } finally {
      await db.query("alter table public.payroll_runs enable always trigger payroll_runs_guard");
    }
    const res = await approveClean(staff.ops.client, [d.line.id], true);
    expect(res.error).toBeNull();
    const out = res.data as CleanOut;
    expect(out.approved).toEqual([]);
    expect(out.refused).toEqual([expect.objectContaining({ line_id: d.line.id, code: "posted" })]);
    expect((await lineFor(await assignmentOf(d.line.id))).status).toBe("pending");
  });

  it("makes a Work Unit (no overtime) for a client-site day and none for an office day (review L2)", async () => {
    const office = await admin
      .from("sites")
      .insert({
        organisation_id: owner.orgId,
        kind: "office",
        name: "Ikeja branch HC",
        centre: CENTRE,
      } as never)
      .select("id")
      .single();
    expect(office.error).toBeNull();
    const officeId = (office.data as { id: string }).id;
    const client = await workedDay();
    const officeDay = await workedDay({ siteId: officeId, office: true });
    const res = await approveClean(staff.ops.client, [client.line.id, officeDay.line.id], true);
    expect(res.error).toBeNull();
    const out = res.data as CleanOut;
    expect(out.approved.map((a) => a.line_id).sort()).toEqual(
      [client.line.id, officeDay.line.id].sort(),
    );
    const units = async (lineId: string) =>
      (
        await db.query<{ ot_minutes: number }>(
          "select ot_minutes from public.work_units where timesheet_line_id = $1",
          [lineId],
        )
      ).rows;
    expect(await units(client.line.id)).toEqual([{ ot_minutes: 0 }]);
    expect(await units(officeDay.line.id)).toEqual([]);
  });

  it("lira_timesheet_review_days gives the dates of a run in review to approvers only (review L4)", async () => {
    const reviewDay = addDays(lagosToday(), -50);
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query("alter table public.payroll_runs disable trigger payroll_runs_guard");
      await db.query(
        `insert into public.payroll_runs (organisation_id, kind, status, period_start, period_end, pay_date,
           rule_set_id, prepared_by, submitted_at, submitted_by, inputs_sha256)
         values ($1, 'regular', 'review', $2, $2, $2, gen_random_uuid(), gen_random_uuid(), now(),
           gen_random_uuid(), repeat('a', 64))`,
        [owner.orgId, reviewDay],
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    } finally {
      await db.query("alter table public.payroll_runs enable always trigger payroll_runs_guard");
    }
    const days = (client: Client) =>
      client.rpc("lira_timesheet_review_days", {
        p_organisation_id: owner.orgId,
        p_from: addDays(reviewDay, -1),
        p_to: addDays(reviewDay, 1),
      });
    for (const client of [owner.client, staff.ops.client, staff.lineManager.client]) {
      const res = await days(client);
      expect(res.error).toBeNull();
      expect(res.data).toEqual([reviewDay]);
    }
    expect((await days(staff.finance.client)).error?.code).toBe("42501");
    expect((await days(other.client)).error?.code).toBe("42501");
  });

  it("is refused for another company", async () => {
    const d = await workedDay();
    const res = await other.client.rpc("approve_clean_timesheet_lines", {
      p_organisation_id: owner.orgId,
      p_line_ids: [d.line.id],
      p_strict: true,
    });
    expect(res.error?.code).toBe("42501");
  });
});

async function assignmentOf(lineId: string): Promise<string> {
  const { rows } = await db.query<{ a: string }>(
    "select shift_assignment_id as a from public.timesheet_lines where id = $1",
    [lineId],
  );
  return rows[0]!.a;
}

describe("lira_query_draft_facts (decision 45)", () => {
  it("gives owner, HR and a super admin the late days with their sites, nothing else", async () => {
    const worker = await addWorker();
    await workedDay({ worker, inAt: "07:40" });
    await workedDay({ worker, day: addDays(DAY, -1) });
    for (const client of [owner.client, staff.hr.client, staff.superAdmin.client]) {
      const res = await facts(client, worker);
      expect(res.error).toBeNull();
      expect(res.data).toEqual({
        first_name: "Amaka",
        days: [{ work_date: DAY, site_name: "Apapa Warehouse 3" }],
      });
    }
  });

  it("leaves out disputed and rejected days", async () => {
    const worker = await addWorker();
    const late = await workedDay({ worker, inAt: "07:40" });
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query("update public.timesheet_lines set status = 'rejected' where id = $1", [
      late.line.id,
    ]);
    await db.query("commit");
    const res = await facts(owner.client, worker);
    expect(res.error).toBeNull();
    expect((res.data as { days: unknown[] }).days).toEqual([]);
  });

  it("refuses line managers, ops managers, Finance and another company", async () => {
    const worker = await addWorker({ line_manager_membership_id: lmMembershipId });
    for (const client of [staff.lineManager.client, staff.ops.client, staff.finance.client]) {
      expect((await facts(client, worker)).error?.code).toBe("42501");
    }
    expect((await facts(other.client, worker)).error?.code).toBe("42501");
    expect((await facts(other.client, worker, "lateness", other.orgId)).error?.code).toBe("P0002");
  });

  it("refuses one's own record, other kinds and more than 62 days", async () => {
    const hrSelf = await createTestUser("hc-hr-self");
    const selfWorker = await addWorker();
    await addMember(hrSelf, "hr", selfWorker);
    expect((await facts(hrSelf.client, selfWorker)).error?.code).toBe("MLQY4");
    const worker = await addWorker();
    expect((await facts(owner.client, worker, "misconduct")).error?.code).toBe("22023");
    expect(
      (await facts(owner.client, worker, "lateness", owner.orgId, addDays(DAY, -70), DAY)).error
        ?.code,
    ).toBe("22023");
  });

  it("refuses an employee who has left", async () => {
    const worker = await addWorker({ status: "ended", end_date: addDays(DAY, -1) });
    expect((await facts(owner.client, worker)).error?.code).toBe("MLQY3");
  });
});
