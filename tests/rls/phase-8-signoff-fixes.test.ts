/**
 * Slice 8.7, the Phase 8 whole-phase review fixes, against the real database (migration
 * 20261211160000_phase_8_signoff_fixes.sql):
 * - M1: a tagged day that is disputed or reopened and approved again keeps its project tag (the
 *   new Work Unit takes it from the day's last cancelled unit), so once the run is released its
 *   labour still counts for the project in project_budget. The tag is not copied to a cancelled
 *   project, or to a project whose site no longer matches.
 * - L4: once the day's pay is in a released run, its tag never changes (MLPJB).
 * - L5: a return names a project only when that project has at least that much of the item
 *   issued to that site, less what came back (MLPJC).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { runMutation } from "@/server/identity/mutate";
import { toProjectBudget } from "@/server/projects/budget";
import { saveProjectSpec, setProjectWorkSpec } from "@/server/projects/projects";
import type { Database } from "@/types/db";

import { namePaidDay } from "./helpers/paid-days";
import { approveRun, releaseThroughBankFile, seedSubmittedRun } from "./helpers/payout";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const CENTRE = "SRID=4326;POINT(3.3611 6.4474)";
const DAY = "2026-10-06";
const at = (day: string, time: string) => Date.parse(`${day}T${time}:00+01:00`);

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let finance: TestUser;
let workerUser: TestUser;
let site = "";
let otherSite = "";
let clientId = "";
let project = "";
let runId = "";
let workerId = "";
let lineId = "";

const ctxOf = (user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: owner.orgId,
  role,
});

async function dbCode(sql: string, params: unknown[]): Promise<string | undefined> {
  try {
    await db.query(sql, params);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

/** Runs `body` as the database owner with ordinary triggers (and foreign keys) off. */
async function asReplica(body: () => Promise<void>) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await body();
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function addSite(name: string, client: string): Promise<string> {
  const row = await admin
    .from("sites")
    .insert({ organisation_id: owner.orgId, client_id: client, name, centre: CENTRE } as never)
    .select("id")
    .single();
  expect(row.error).toBeNull();
  return row.data!.id;
}

/** A manned-post contract, post, shift and assignment for `worker` on `day`, triggers off. */
async function rostered(worker: string, day: string, siteId: string) {
  const [contract, post, shift, assignment] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  const starts = new Date(at(day, "07:00"));
  const ends = new Date(at(day, "19:00"));
  await asReplica(async () => {
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
       values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
      [contract, owner.orgId, clientId, `SO-${contract.slice(0, 8)}`],
    );
    await db.query(
      `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
       values ($1, $2, $3, $4, $5, 'Guard', 'Day', 'shift', $6)`,
      [post, owner.orgId, contract, siteId, `Gate ${post.slice(0, 6)} · Day`, day],
    );
    await db.query(
      `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
      [shift, owner.orgId, post, contract, siteId, day, starts, ends],
    );
    await db.query(
      `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
      [assignment, owner.orgId, shift, siteId, day, worker, starts, ends],
    );
  });
  for (const [kind, when] of [
    ["in", starts],
    ["out", ends],
  ] as const) {
    await db.query(
      `insert into public.punches (id, organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
         shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
         clock_drift_seconds, geofence_result, flags, payload_hash, created_at)
       values ($1, $2, $3, $4, 'self', $5, $6, $7, $8, $9, $9, $9, 'elapsed', 0, 'inside', '{}',
         md5(gen_random_uuid()::text), $9)`,
      [
        randomUUID(),
        owner.orgId,
        worker,
        kind,
        randomUUID(),
        randomUUID(),
        assignment,
        siteId,
        when,
      ],
    );
  }
  const refreshed = await owner.client.rpc("refresh_timesheet_lines", {
    p_organisation_id: owner.orgId,
    p_from: day,
    p_to: day,
  });
  expect(refreshed.error).toBeNull();
  const { rows } = await db.query<{ id: string }>(
    "select id::text from public.timesheet_lines where shift_assignment_id = $1",
    [assignment],
  );
  expect(rows).toHaveLength(1);
  return { contract, line: rows[0]!.id };
}

async function units(line: string) {
  const { rows } = await db.query<{ status: string; project_id: string | null }>(
    `select status, project_id::text from public.work_units
     where timesheet_line_id = $1 order by created_at, id`,
    [line],
  );
  return rows;
}

const approve = (line: string) =>
  owner.client.rpc("approve_timesheet_line", { p_organisation_id: owner.orgId, p_line_id: line });

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("p87-owner", "Sign-off Fixes Org");
  finance = await createTestUser("p87-fin");
  workerUser = await createTestUser("p87-worker");
  expect(
    (
      await insertMembership(admin, {
        organisation_id: owner.orgId,
        user_id: finance.id,
        role: "finance",
      })
    ).error,
  ).toBeNull();

  const made = await admin.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Harbour Holdings",
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@client.example",
  });
  expect(made.error).toBeNull();
  clientId = made.data!;
  site = await addSite("Harbour Gate", clientId);
  otherSite = await addSite("Harbour Yard", clientId);

  ({ id: project } = await runMutation(ctxOf(owner, "owner"), saveProjectSpec, {
    name: "Gate refit",
    projectType: "client",
    kind: "physical",
    clientId,
    siteId: site,
    status: "active",
  }));

  // An October run in review: its worker's day is tagged, disputed, reopened and approved again
  // before the run is approved and released.
  const run = await seedSubmittedRun(admin, owner, { count: 1 });
  runId = run.runId;
  workerId = run.workers[0]!.workerId;
  ({ line: lineId } = await rostered(workerId, DAY, site));
  const { error } = await admin.from("memberships").insert({
    organisation_id: owner.orgId,
    user_id: workerUser.id,
    role: "worker",
    worker_id: workerId,
  });
  expect(error).toBeNull();
});

afterAll(async () => {
  await db?.end();
});

describe("M1: a tagged day keeps its project when it is approved again", () => {
  it("keeps the tag through a dispute and a reopen, and the released labour counts", async () => {
    expect((await approve(lineId)).error).toBeNull();
    const tagged = await runMutation(ctxOf(owner, "owner"), setProjectWorkSpec, {
      projectId: project,
      from: DAY,
      to: DAY,
    });
    expect(tagged.count).toBe(1);

    // The worker disputes the day: its unit is cancelled; approved again, the new unit keeps it.
    const disputed = await workerUser.client.rpc("dispute_timesheet_line", {
      p_line_id: lineId,
      p_reason: "I clocked out at 19:30",
    });
    expect(disputed.error).toBeNull();
    expect((await approve(lineId)).error).toBeNull();
    expect(await units(lineId)).toEqual([
      { status: "cancelled", project_id: project },
      { status: "approved", project_id: project },
    ]);

    // Reopened and approved again: still tagged.
    const reopened = await owner.client.rpc("reopen_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: lineId,
      p_reason: "Late clock-out arrived",
    });
    expect(reopened.error).toBeNull();
    expect((await approve(lineId)).error).toBeNull();
    const after = await units(lineId);
    expect(after).toHaveLength(3);
    expect(after.filter((u) => u.status === "approved")).toEqual([
      { status: "approved", project_id: project },
    ]);

    await approveRun(admin, owner.orgId, runId, finance);
    await releaseThroughBankFile(admin, owner, runId, finance);
    const slip = await db.query<{ cost: string }>(
      "select employer_cost_kobo::text as cost from public.payslips where run_id = $1 and worker_id = $2",
      [runId, workerId],
    );
    const cost = BigInt(slip.rows[0]!.cost);
    expect(cost).toBeGreaterThan(0n);
    const read = async () => {
      const { data, error } = await owner.client.rpc("project_budget", {
        p_organisation_id: owner.orgId,
        p_project_id: project,
      });
      expect(error).toBeNull();
      return toProjectBudget(data);
    };
    // Slice 8.8 review M1: a payslip is split over the days it paid. This run was prepared
    // before the day existed, so it didn't pay it: no labour yet, and the day waits.
    const unpaid = await read();
    expect(unpaid.actual.labourKobo).toBe(0n);
    expect(unpaid.actual.labourMinutesWaiting).toBe(720);
    // Once the payslip pays it (named as its source, as a recalculated run does), it counts.
    const payslip = await db.query<{ id: string }>(
      "select id::text from public.payslips where run_id = $1 and worker_id = $2",
      [runId, workerId],
    );
    await db.query("begin");
    try {
      await namePaidDay(db, {
        organisationId: owner.orgId,
        payslipId: payslip.rows[0]!.id,
        runId,
        workerId,
        lineId,
        date: DAY,
      });
      await db.query("commit");
    } catch (e) {
      await db.query("rollback");
      throw e;
    }
    const view = await read();
    expect(view.actual.labourKobo).toBe(cost);
    expect(view.actual.labourMinutes).toBe(720);
    expect(view.actual.labourMinutesWaiting).toBe(0);
  });

  it("L4: leaves a released day's tag as it is, and the table refuses a change (MLPJB)", async () => {
    // Re-review L1: the call leaves the released approved day out and counts it; the cancelled
    // units of that day (not paid) are still untagged.
    const untag = await runMutation(ctxOf(owner, "owner"), setProjectWorkSpec, {
      projectId: project,
      from: DAY,
      to: DAY,
      untag: true,
    });
    expect(untag).toEqual({ count: 2, untagged: true, skipped: 1 });
    // The trigger stays the backstop: past work_units_guard (as set_project_work opens it), the
    // table owner is refused too.
    await db.query("begin");
    try {
      await db.query("select set_config('metalira.project_work_tag', 'on', true)");
      expect(
        await dbCode(
          `update public.work_units set project_id = null
           where timesheet_line_id = $1 and status = 'approved'`,
          [lineId],
        ),
      ).toBe("MLPJB");
    } finally {
      await db.query("rollback");
    }
    expect((await units(lineId)).filter((u) => u.status === "approved")).toEqual([
      { status: "approved", project_id: project },
    ]);
  });

  it("re-review L1: a range over a released and an unreleased day tags only the unreleased one", async () => {
    const { id: yard } = await runMutation(ctxOf(owner, "owner"), saveProjectSpec, {
      name: "Yard paving",
      projectType: "client",
      kind: "physical",
      clientId,
      siteId: otherSite,
      status: "active",
    });
    // Two approved, untagged days at the yard: 7 Oct (in the released October run) and 28 Nov.
    const unitOn = async (date: string) => {
      const id = randomUUID();
      await asReplica(async () => {
        await db.query(
          `insert into public.work_units (
             id, organisation_id, contract_id, site_id, post_id, shift_id, timesheet_line_id,
             worker_id, kind, work_date, unit, quantity_minutes, ot_minutes, contract_type,
             billable, approved_decision_id
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, 'shift_post', $9, 'shift', 480, 0,
             'manned_post', true, $10)`,
          [
            id,
            owner.orgId,
            randomUUID(),
            otherSite,
            randomUUID(),
            randomUUID(),
            randomUUID(),
            workerId,
            date,
            randomUUID(),
          ],
        );
      });
      return id;
    };
    const released = await unitOn("2026-10-07");
    const open = await unitOn("2026-11-28");
    const tagged = await runMutation(ctxOf(owner, "owner"), setProjectWorkSpec, {
      projectId: yard,
      from: "2026-10-01",
      to: "2026-11-30",
    });
    expect(tagged).toEqual({ count: 1, untagged: false, skipped: 1 });
    const { rows } = await db.query<{ id: string; project: string | null }>(
      "select id::text, project_id::text as project from public.work_units where id = any($1::uuid[])",
      [[released, open]],
    );
    expect(Object.fromEntries(rows.map((r) => [r.id, r.project]))).toEqual({
      [released]: null,
      [open]: yard,
    });
  });

  it("never copies the tag to a cancelled project or one whose site changed", async () => {
    // A real day in November (not released), approved and tagged to `target`; then the project is
    // changed, the day reopened and approved again: the new unit has no project.
    const retagged = async (
      day: string,
      change: (target: string) => Promise<unknown>,
    ): Promise<string | null | undefined> => {
      const { id: target } = await runMutation(ctxOf(owner, "owner"), saveProjectSpec, {
        name: `Job ${day}`,
        projectType: "client",
        kind: "physical",
        clientId,
        siteId: site,
        status: "active",
      });
      const { line } = await rostered(workerId, day, site);
      expect((await approve(line)).error).toBeNull();
      const done = await runMutation(ctxOf(owner, "owner"), setProjectWorkSpec, {
        projectId: target,
        from: day,
        to: day,
      });
      expect(done.count).toBe(1);
      await change(target);
      const reopened = await owner.client.rpc("reopen_timesheet_line", {
        p_organisation_id: owner.orgId,
        p_line_id: line,
        p_reason: "Checked again",
      });
      expect(reopened.error).toBeNull();
      expect((await approve(line)).error).toBeNull();
      return (await units(line)).find((u) => u.status === "approved")?.project_id;
    };
    const edit = (target: string, over: Record<string, unknown>) =>
      runMutation(ctxOf(owner, "owner"), saveProjectSpec, {
        projectId: target,
        name: `Changed job ${target.slice(0, 8)}`,
        kind: "physical",
        siteId: site,
        status: "active",
        ...over,
      });
    expect(await retagged("2026-11-25", (t) => edit(t, { status: "cancelled" }))).toBeNull();
    expect(await retagged("2026-11-26", (t) => edit(t, { siteId: otherSite }))).toBeNull();
    // Unchanged, the tag follows the day.
    const kept = await retagged("2026-11-27", async () => undefined);
    expect(kept).not.toBeNull();
  });
});

describe("L5: a return to a project needs that project's issues at that site (MLPJC)", () => {
  it("refuses a return over what was issued, or to another project or site", async () => {
    const { id: second } = await runMutation(ctxOf(owner, "owner"), saveProjectSpec, {
      name: "Second job",
      projectType: "client",
      kind: "physical",
      clientId,
      siteId: site,
      status: "active",
    });
    const store = randomUUID();
    const item = randomUUID();
    await asReplica(async () => {
      await db.query(
        `insert into public.stores (id, organisation_id, name, site_id) values ($1, $2, 'Main store', $3)`,
        [store, owner.orgId, site],
      );
      await db.query(
        `insert into public.items (id, organisation_id, name, unit) values ($1, $2, 'Paint', 'litre')`,
        [item, owner.orgId],
      );
    });
    const move = (args: Record<string, unknown>) =>
      owner.client.rpc("record_stock_movement", {
        p_organisation_id: owner.orgId,
        p_store_id: store,
        p_item_id: item,
        p_qty_milli: "1000",
        p_movement_date: lagosToday(),
        ...args,
      } as never);
    expect(
      (await move({ p_kind: "purchase", p_qty_milli: "10000", p_total_kobo: "500000" })).error,
    ).toBeNull();
    expect(
      (await move({ p_kind: "issue", p_qty_milli: "3000", p_site_id: site, p_project_id: project }))
        .error,
    ).toBeNull();

    const back = (qty: string, siteId: string, projectId: string) =>
      move({ p_kind: "return", p_qty_milli: qty, p_site_id: siteId, p_project_id: projectId });
    expect((await back("4000", site, project)).error?.code).toBe("MLPJC");
    expect((await back("1000", site, second)).error?.code).toBe("MLPJC");
    expect((await back("1000", otherSite, project)).error?.code).toBe("MLPJC");
    // A return with no project is unaffected.
    expect((await move({ p_kind: "return", p_site_id: otherSite })).error).toBeNull();
    expect((await back("2000", site, project)).error).toBeNull();
    // 1 litre left to come back to the project, never 2.
    expect((await back("2000", site, project)).error?.code).toBe("MLPJC");
    expect((await back("1000", site, project)).error).toBeNull();
    expect((await back("1", site, project)).error?.code).toBe("MLPJC");
  });
});
