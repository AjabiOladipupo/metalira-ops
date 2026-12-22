/**
 * Slice 13.10: the attendance figures on /app/timesheets, against the real database.
 * - Who is counted follows who is seen: an owner and an ops manager every day, a line manager only
 *   the people who report to them, other companies nobody; finance alone is refused.
 * - The page reads every day of the period, past the 1,000 rows one answer holds.
 * - A shift with no clock-in isn't missed for someone on approved leave (when the day was decided
 *   before the leave), on a public holiday, or who doesn't clock in (12.9). What the reader can't
 *   read is reported as not known, never guessed.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { accessFromRole } from "@/lib/access";
import { addDays, lagosToday } from "@/lib/dates";
import { NOTHING_KNOWN, attendanceFigures } from "@/lib/timesheets/dashboard";
import { periodFor } from "@/lib/timesheets/minutes";
import { exportTimesheetsSpec } from "@/server/exports/specs";
import { loadAttendanceOff } from "@/server/people/attendance";
import { loadNotMissed } from "@/server/workforce/attendance-reasons";
import { previewBulkTimesheetSpec } from "@/server/workforce/timesheet-bulk";
import { bulkReopenSpec, previewBulkReopenSpec } from "@/server/workforce/timesheet-reopen";
import { loadTimesheetReview } from "@/server/workforce/timesheet-review-data";
import type { Role } from "@/lib/roles";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const DAY = addDays(lagosToday(), -3);
const at = (time: string) => new Date(`${DAY}T${time}:00+01:00`);

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let ops: TestUser;
let lead: TestUser;
let finance: TestUser;
let financeLead: TestUser;
let hr: TestUser;
let adminUser: TestUser;
let linked: TestUser;
let narrow: TestUser;
let site: string;
const people = {} as Record<"present" | "late" | "missed" | "leave" | "reopened" | "off", string>;

/** Seeds as the database owner with triggers and foreign keys off, in one transaction. */
async function quietly(run: () => Promise<void>) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await run();
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function addWorker(
  orgId: string,
  name: string,
  manager: string | null = null,
  email: string | null = null,
) {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `AD-${randomUUID().slice(0, 6)}`,
      first_name: name,
      last_name: "Udo",
      employment_type: "permanent",
      start_date: "2025-01-06",
      line_manager_membership_id: manager,
      email,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function shift(workerId: string, clockIn: string | null) {
  const [contract, post, shiftId, assignment] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  const org = owner.orgId;
  await quietly(async () => {
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
       values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
      [contract, org, randomUUID(), `AD-${contract.slice(0, 8)}`],
    );
    await db.query(
      `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
       values ($1, $2, $3, $4, $5, 'Guard', 'Day', 'shift', $6)`,
      [post, org, contract, site, `Gate ${post.slice(0, 6)}`, DAY],
    );
    await db.query(
      `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
      [shiftId, org, post, contract, site, DAY, at("07:00"), at("19:00")],
    );
    await db.query(
      `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
      [assignment, org, shiftId, site, DAY, workerId, at("07:00"), at("19:00")],
    );
    for (const [kind, time] of clockIn
      ? ([
          ["in", clockIn],
          ["out", "19:00"],
        ] as const)
      : []) {
      await db.query(
        `insert into public.punches (organisation_id, worker_id, kind, recorded_by_user, client_event_id,
           shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
           clock_drift_seconds, geofence_result, flags, payload_hash)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8, $8, 'elapsed', 0, 'inside', '{}',
           md5(gen_random_uuid()::text))`,
        [org, workerId, kind, randomUUID(), randomUUID(), assignment, site, at(time)],
      );
    }
  });
}

const access = (role: Role) => accessFromRole(role);

async function figuresFor(client: Client, role: Role) {
  const review = await loadTimesheetReview(client, owner.orgId, DAY);
  const known = await loadNotMissed(client, owner.orgId, access(role), review);
  return {
    review,
    unknown: known.unknown,
    figures: attendanceFigures(review.days, {
      from: DAY,
      to: DAY,
      why: known.why,
      mineOnly: false,
    }),
  };
}

beforeAll(async () => {
  // The bulk previews are signed with a key derived from it.
  process.env.PII_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("ad-owner", "Attendance Org");
  other = await createTenantUser("ad-other", "Other Attendance Org");
  ops = await createTestUser("ad-ops");
  lead = await createTestUser("ad-lead");
  finance = await createTestUser("ad-finance");
  financeLead = await createTestUser("ad-finance-lead");
  hr = await createTestUser("ad-hr");
  adminUser = await createTestUser("ad-admin");
  linked = await createTestUser("ad-linked");
  narrow = await createTestUser("ad-narrow");
  const member = async (
    user: TestUser,
    role: "ops_manager" | "line_manager" | "finance" | "hr" | "admin",
  ) => {
    const { data, error } = await admin
      .from("memberships")
      .insert({ organisation_id: owner.orgId, user_id: user.id, role })
      .select("id")
      .single();
    expect(error).toBeNull();
    return data!.id;
  };
  await member(ops, "ops_manager");
  await member(finance, "finance");
  await member(hr, "hr");
  await member(adminUser, "admin");
  const financeLeadId = await member(financeLead, "finance");
  await member(linked, "ops_manager");
  const leadId = await member(lead, "line_manager");
  const { data: clientId, error } = await admin.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Coastline Logistics",
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@coastline.example",
  });
  expect(error).toBeNull();
  const row = await admin
    .from("sites")
    .insert({
      organisation_id: owner.orgId,
      client_id: clientId!,
      name: "Apapa Warehouse 3",
      centre: "SRID=4326;POINT(3.3611 6.4474)",
    } as never)
    .select("id")
    .single();
  expect(row.error).toBeNull();
  site = row.data!.id;
  people.present = await addWorker(owner.orgId, "Present");
  people.late = await addWorker(owner.orgId, "Late", leadId);
  people.missed = await addWorker(owner.orgId, "Missed", leadId, linked.email);
  people.leave = await addWorker(owner.orgId, "Leave", leadId);
  people.reopened = await addWorker(owner.orgId, "Reopened", leadId);
  people.off = await addWorker(owner.orgId, "Off", financeLeadId);
  await shift(people.present, "07:00");
  await shift(people.late, "08:00");
  await shift(people.missed, null);
  await shift(people.leave, null);
  await shift(people.reopened, null);
  await shift(people.off, null);

  // The leave days are decided first (one is then opened again), and the leave is approved after:
  // their lines stay, as no-shows.
  const first = await loadTimesheetReview(owner.client, owner.orgId, DAY);
  const line = first.days.find((d) => d.workerId === people.reopened)!.id;
  for (const fn of ["reject_timesheet_line", "reopen_timesheet_line"] as const) {
    const res = await owner.client.rpc(fn, {
      p_organisation_id: owner.orgId,
      p_line_id: line,
      p_reason: "Asking the site first",
    });
    expect(res.error).toBeNull();
  }
  await quietly(async () => {
    await db.query(
      `update public.timesheet_lines set status = 'approved', decided_at = now()
       where organisation_id = $1 and worker_id = $2`,
      [owner.orgId, people.leave],
    );
    for (const worker of [people.leave, people.reopened]) {
      await db.query(
        `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year, start_date, end_date, days, status)
         values ($1, $2, $3, $4, $5, $5, 1, 'approved')`,
        [owner.orgId, worker, randomUUID(), Number(DAY.slice(0, 4)), DAY],
      );
    }
    await db.query(
      `insert into public.attendance_settings (organisation_id, version, scope, worker_id, attendance, effective_from, created_by)
       values ($1, 1, 'worker', $2, 'off', $3, $4)`,
      [owner.orgId, people.off, DAY, owner.id],
    );
    // Its employee record is a week old, so it can be linked (MC.1).
    await db.query(
      `update public.audit_log set at = now() - interval '8 days'
       where entity = 'workers' and entity_id = $1 and action = 'workers.insert'`,
      [people.missed],
    );
  });

  // A manager login linked to their own employee record, through the real steps (MC.1).
  const started = await owner.client.rpc("start_manager_clock_link", {
    p_organisation_id: owner.orgId,
    p_worker_id: people.missed,
  });
  expect(started.error).toBeNull();
  const accepted = await linked.client.rpc("accept_manager_clock_link", {
    p_link_id: (started.data as { link_id: string }).link_id,
  });
  expect(accepted.error).toBeNull();

  // A real custom role: the HR pack, showing Timesheets only.
  const role = await owner.client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: "Timesheet checker",
    p_packs: ["hr"],
    p_areas: ["timesheets"],
  });
  expect(role.error).toBeNull();
  const invite = await owner.client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: narrow.email,
    p_role: "custom",
    p_custom_role_id: role.data!,
  });
  expect(invite.error).toBeNull();
  const joined = await narrow.client.rpc("accept_membership_invite", { p_token: invite.data! });
  expect(joined.error).toBeNull();
});

afterAll(async () => {
  await db?.end();
});

describe("who is counted", () => {
  it("counts the whole company for the owner, without leave and people who don't clock in", async () => {
    const { figures, unknown } = await figuresFor(owner.client, "owner");
    expect(figures.total).toEqual({ days: 6, present: 2, late: 1, missed: 1, waiting: 5 });
    expect(figures.notMissed).toEqual({ leave: 2, holiday: 0, off: 1 });
    expect(unknown).toEqual([]);
    expect(figures.bySite).toEqual([{ key: site, ...figures.total }]);
  });

  it("tells an ops manager that leave they can't read may still count as missed", async () => {
    const { figures, unknown } = await figuresFor(ops.client, "ops_manager");
    expect(figures.total).toMatchObject({ days: 6, present: 2, late: 1, missed: 3 });
    expect(figures.notMissed).toEqual({ leave: 0, holiday: 0, off: 1 });
    expect(unknown).toEqual(["leave"]);
  });

  it("counts only a line manager's own people, in every figure", async () => {
    const { review, figures, unknown } = await figuresFor(lead.client, "line_manager");
    expect(new Set(review.days.map((d) => d.workerId))).toEqual(
      new Set([people.late, people.missed, people.leave, people.reopened]),
    );
    expect(figures.total).toEqual({ days: 4, present: 1, late: 1, missed: 1, waiting: 3 });
    expect(figures.notMissed).toEqual({ leave: 2, holiday: 0, off: 0 });
    expect(unknown).toEqual([]);
  });

  it("refuses finance with no team, and another company", async () => {
    for (const client of [finance.client, other.client]) {
      await expect(loadTimesheetReview(client, owner.orgId, DAY)).rejects.toThrow("42501");
    }
  });

  it("gives an admin and HR the owner's figures", async () => {
    const all = (await figuresFor(owner.client, "owner")).figures;
    for (const [user, role] of [
      [adminUser, "admin"],
      [hr, "hr"],
    ] as const) {
      const seen = await figuresFor(user.client, role);
      expect(seen.figures).toEqual(all);
      expect(seen.unknown).toEqual([]);
    }
  });

  it("counts only their own people for a finance user with a team", async () => {
    const { review, figures, unknown } = await figuresFor(financeLead.client, "finance");
    expect(review.days.map((d) => d.workerId)).toEqual([people.off]);
    expect(figures.total).toEqual({ days: 1, present: 0, late: 0, missed: 0, waiting: 1 });
    expect(figures.notMissed).toEqual({ leave: 0, holiday: 0, off: 1 });
    expect(unknown).toEqual([]);
  });

  it("shows a linked manager their own day, never as one they can decide", async () => {
    const { review } = await figuresFor(linked.client, "ops_manager");
    expect(review.days).toHaveLength(6);
    expect(review.days.filter((d) => !d.canDecide).map((d) => d.workerId)).toEqual([people.missed]);
    const mine = attendanceFigures(review.days, {
      from: DAY,
      to: DAY,
      why: NOTHING_KNOWN,
      mineOnly: true,
    });
    expect(mine.total).toMatchObject({ days: 6, waiting: 4 });
  });

  it("says who doesn't clock in isn't known to a custom role showing Timesheets only", async () => {
    const review = await loadTimesheetReview(narrow.client, owner.orgId, DAY);
    expect(review.days).toHaveLength(6);
    // The database refuses it too, so nothing is guessed from an empty answer.
    await expect(loadAttendanceOff(narrow.client, owner.orgId, DAY, DAY)).rejects.toThrow();
    const role = accessFromRole("custom", {
      role: { id: randomUUID(), name: "Timesheet checker" },
      packs: ["hr"],
      areas: ["timesheets"],
    });
    const known = await loadNotMissed(narrow.client, owner.orgId, role, review);
    expect(known.unknown).toEqual(["off"]);
    expect(known.why.off).toEqual([]);
    const figures = attendanceFigures(review.days, {
      from: DAY,
      to: DAY,
      why: known.why,
      mineOnly: false,
    });
    expect(figures.total).toMatchObject({ days: 6, missed: 2 });
    expect(figures.notMissed).toEqual({ leave: 2, holiday: 0, off: 0 });
    // Showing Timesheets shows the people on them, so the page's filters can check every day.
    const { data } = await narrow.client
      .from("workers")
      .select("id")
      .eq("organisation_id", owner.orgId);
    const readable = new Set((data ?? []).map((w) => w.id));
    expect(review.days.every((d) => readable.has(d.workerId))).toBe(true);
  });

  it("counts nobody as missed on a public holiday", async () => {
    await quietly(async () => {
      await db.query(
        `insert into public.public_holidays (organisation_id, holiday_date, name, created_by)
         values ($1, $2, 'Founders day', $3)`,
        [owner.orgId, DAY, owner.id],
      );
    });
    try {
      const { figures } = await figuresFor(lead.client, "line_manager");
      expect(figures.total.missed).toBe(0);
      expect(figures.notMissed).toEqual({ leave: 2, holiday: 1, off: 0 });
    } finally {
      await quietly(async () => {
        await db.query("delete from public.public_holidays where organisation_id = $1", [
          owner.orgId,
        ]);
      });
    }
  });
});

describe("a long period", () => {
  it(
    "reads every day, past the 1,000 rows one answer holds, and acts on them",
    { timeout: 180_000 },
    async () => {
      const worker = await addWorker(other.orgId, "Many");
      const { data: org } = await admin
        .from("organisations")
        .select("pay_cycle_start_day")
        .eq("id", other.orgId)
        .single();
      const period = periodFor(DAY, org!.pay_cycle_start_day);
      const sheet = randomUUID();
      await quietly(async () => {
        await db.query(
          `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
         values ($1, $2, $3, $4, $5)`,
          [sheet, other.orgId, worker, period.start, period.end],
        );
        await db.query(
          `insert into public.timesheet_lines (organisation_id, timesheet_id, worker_id, work_date,
           shift_assignment_id, shift_id, post_id, site_id, scheduled_minutes, worked_minutes, status, decided_at)
         select $1, $2, $3, $4::date + (n % 28), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
           gen_random_uuid(), 720, 720, 'approved', now()
         from generate_series(1, 1100) n`,
          [other.orgId, sheet, worker, period.start],
        );
        await db.query(
          `insert into public.timesheet_decisions (organisation_id, line_id, worker_id, decision, actor_id,
           scheduled_minutes, worked_minutes, late_minutes, early_minutes, ot_minutes)
         select organisation_id, id, worker_id, 'approved', $2, 720, 720, 0, 0, 0
         from public.timesheet_lines where organisation_id = $1 and work_date = $3::date + 27`,
          [other.orgId, other.id, period.start],
        );
      });
      const review = await loadTimesheetReview(other.client, other.orgId, DAY);
      expect(review.days).toHaveLength(1100);
      expect(new Set(review.days.map((d) => d.id)).size).toBe(1100);

      // The tools take a day past row 1,000: an export, and Approve selected (already decided here,
      // so it is reported, not refused as a day off the list).
      const last = [...review.days].sort((a, b) =>
        a.workDate === b.workDate ? (a.id < b.id ? -1 : 1) : a.workDate < b.workDate ? -1 : 1,
      )[1099]!;
      const ctx = {
        supabase: other.client,
        organisationId: other.orgId,
        userId: other.id,
        role: "owner" as const,
        access: access("owner"),
      };
      const file = await exportTimesheetsSpec.run({
        ...ctx,
        data: { list: "timesheets", period: DAY, ids: [last.id] },
      });
      expect(file.count).toBe(1);
      const picked = { period: DAY, lineIds: [last.id] };
      const preview = await previewBulkTimesheetSpec.run({ ...ctx, data: picked });
      expect(preview.refused).toMatchObject([{ lineId: last.id, code: "decided" }]);
      const reopen = { ...picked, reason: "Client queried these hours" };
      const asked = await previewBulkReopenSpec.run({ ...ctx, data: reopen });
      expect(asked.done.map((d) => d.lineId)).toEqual([last.id]);
      const reopened = await bulkReopenSpec.run({
        ...ctx,
        data: {
          ...reopen,
          actIds: asked.selection.act,
          expectedDigest: asked.selection.digest,
          pins: asked.pins,
        },
      });
      expect(reopened.done.map((d) => d.lineId)).toEqual([last.id]);
    },
  );
});
