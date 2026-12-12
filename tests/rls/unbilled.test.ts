/**
 * Slice 6.1: the unbilled read and recorded jobs, against the real database
 * (migration 20261127110000_unbilled):
 * - public.unbilled_inputs is read by owner, admin, finance and ops_manager; hr, line managers,
 *   another company and an untrusted session are refused (42501). It gives the golden October
 *   work, priced by the server path at ₦597,500, ₦418,000 and ₦396,000 before VAT, with the
 *   night shifts that have no rate line held out; no worker ids or names leave it.
 * - office sites never reach it, and a recorded job at an office is refused;
 * - record_job: owner, finance and ops_manager on a live per_job contract only (MLJB1), inside
 *   its dates and not in the future (MLJB3), at one of its client sites (MLJB4), with a job rate
 *   in force that day (MLJB5), a whole quantity (MLJB6) and plain text (MLJB7); audited;
 * - work_units keeps a shift_post's post, shift, day, worker and approval required, and a job
 *   carries none of them;
 * - cancel_job cancels once with a reason; the job stays (never deleted, never changed);
 * - reopen and dispute call the billed hook.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { loadUnbilledQueue, parseUnbilledInputs } from "@/server/business/invoicing/unbilled";
import type { Database } from "@/types/db";

import { seedGoldenUnbilled, type GoldenUnbilled } from "./helpers/unbilled";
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

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";
const UP_TO = "2026-10-31";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let adminUser: TestUser;
let ops: TestUser;
let hr: TestUser;
let lineManager: TestUser;
let seed: GoldenUnbilled;
let jobs: NonNullable<GoldenUnbilled["jobs"]>;

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: orgId, user_id: user.id, role });
  expect(error).toBeNull();
}

function read(by: Client, orgId = owner.orgId, upTo = UP_TO) {
  return by.rpc("unbilled_inputs", { p_organisation_id: orgId, p_up_to: upTo });
}

function recordJob(
  by: Client,
  overrides: Partial<{
    contract: string;
    site: string;
    date: string;
    role: string;
    band: string;
    quantity: number;
    description: string;
  }> = {},
) {
  return by.rpc("record_job", {
    p_organisation_id: owner.orgId,
    p_contract_id: overrides.contract ?? jobs.contractId,
    p_site_id: overrides.site ?? jobs.siteId,
    p_work_date: overrides.date ?? "2026-10-20",
    p_role: overrides.role ?? "Deep clean",
    p_band: overrides.band ?? "",
    p_quantity: overrides.quantity ?? 4,
    p_description: overrides.description ?? "Deep clean, floors 1 to 3",
  });
}

/** Runs `sql` as the database owner with ordinary triggers off; returns the SQLSTATE refused. */
async function refusedInReplica(sql: string, values: unknown[]): Promise<string | undefined> {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(sql, values);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  } finally {
    await db.query("rollback");
  }
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("ub-owner", "Unbilled Org");
  other = await createTenantUser("ub-other", "Other Unbilled Org");
  finance = await createTestUser("ub-fin");
  adminUser = await createTestUser("ub-admin");
  ops = await createTestUser("ub-ops");
  hr = await createTestUser("ub-hr");
  lineManager = await createTestUser("ub-lm");
  await addMember(finance, "finance");
  await addMember(adminUser, "admin");
  await addMember(ops, "ops_manager");
  await addMember(hr, "hr");
  await addMember(lineManager, "line_manager");
  seed = await seedGoldenUnbilled(owner.orgId, { withJobs: true, withPending: true });
  jobs = seed.jobs!;
});

afterAll(async () => {
  await db?.end();
});

describe("the unbilled read", () => {
  it("is read by owner, admin, finance and ops_manager", async () => {
    for (const user of [owner, adminUser, finance, ops]) {
      const { data, error } = await read(user.client);
      expect(error).toBeNull();
      expect(() => parseUnbilledInputs(data)).not.toThrow();
    }
  });

  it("refuses hr, line managers, another company and anonymous callers", async () => {
    for (const user of [hr, lineManager, other]) {
      const { error } = await read(user.client);
      expect(error?.code).toBe(DENIED);
    }
    const { error } = await read(anonClient());
    expect(error).not.toBeNull();
  });

  it("refuses a day after today", async () => {
    const { error } = await read(owner.client, owner.orgId, addDays(lagosToday(), 2));
    expect(error?.code).toBe("22023");
  });

  it("names no worker", async () => {
    const { data } = await read(finance.client);
    const text = JSON.stringify(data);
    expect(text).not.toMatch(/worker_id|first_name|last_name|staff_id/);
    // Pending days come as counts and sums per rate key, never one row per day.
    const pending = (data as { pending: Record<string, unknown>[] }).pending;
    expect(pending.length).toBeGreaterThan(0);
    for (const row of pending) expect(Object.keys(row)).not.toContain("work_date");
  });

  it("prices the golden October work at each rate card and holds out the night shifts", async () => {
    const queue = await loadUnbilledQueue(finance.client, owner.orgId, {
      upTo: UP_TO,
      billToToday: false,
    });
    const subtotal = (name: string) =>
      queue.clients.find((c) => c.clientName === name)?.subtotalKobo;
    expect(subtotal("Coastline Logistics")).toBe(59_750_000n);
    expect(subtotal("Marina Towers")).toBe(41_800_000n);
    expect(subtotal("Greenfield Estates")).toBe(39_600_000n);
    const greenfield = queue.clients.find((c) => c.clientName === "Greenfield Estates")!;
    expect(greenfield.contracts[0]!.heldOut).toEqual([
      expect.objectContaining({ reason: "no_rate_line", label: "Guard · Night", count: 2 }),
    ]);
    // One pending Coastline night: about ₦15,000 at today's rates, not in the totals.
    expect(queue.pending.days).toBe(1);
    expect(queue.pending.estimateKobo).toBe(1_500_000n);
  });

  it("leaves out the clients not asked for", async () => {
    const queue = await loadUnbilledQueue(owner.client, owner.orgId, {
      upTo: UP_TO,
      billToToday: false,
      clientIds: [seed.marina.clientId],
    });
    expect(queue.clients.map((c) => c.clientName)).toEqual(["Marina Towers"]);
  });
});

describe("office sites never reach the queue", () => {
  it("refuses a recorded job at an office", async () => {
    const { error } = await recordJob(ops.client, { site: jobs.officeId });
    expect(error?.code).toBe("MLJB4");
  });

  it("refuses a Work Unit at an office for the database owner too (MLHO4)", async () => {
    const code = await refusedInReplica(
      `insert into public.work_units (
         organisation_id, contract_id, site_id, worker_id, kind, work_date, unit, quantity_minutes,
         contract_type, billable, rate_role, rate_band, quantity, description, recorded_by
       ) values ($1, $2, $3, null, 'job', '2026-10-20', 'job', 0, 'per_job', true, 'Deep clean',
         'standard', 1, 'At the office', $4)`,
      [owner.orgId, jobs.contractId, jobs.officeId, owner.id],
    );
    expect(code).toBe("MLHO4");
  });

  it("filters the read to client sites", async () => {
    const { rows } = await db.query<{ src: string }>(
      "select pg_get_functiondef('private.unbilled_inputs(uuid, date, uuid[])'::regprocedure) as src",
    );
    expect(rows[0]!.src).toMatch(/s\.kind = 'client'/);
  });
});

describe("recording a job", () => {
  let jobId: string;

  it("records a billable job for ops_manager, audited, and the queue prices it", async () => {
    const { data, error } = await recordJob(ops.client);
    expect(error).toBeNull();
    jobId = (data as { work_unit_id: string }).work_unit_id;
    const { rows } = await db.query(
      `select kind, unit, billable, status, quantity, rate_role, rate_band, post_id, shift_id,
              timesheet_line_id, approved_decision_id, recorded_by::text
       from public.work_units where id = $1`,
      [jobId],
    );
    expect(rows[0]).toEqual({
      kind: "job",
      unit: "job",
      billable: true,
      status: "approved",
      quantity: 4,
      rate_role: "Deep clean",
      rate_band: "standard",
      post_id: null,
      shift_id: null,
      timesheet_line_id: null,
      approved_decision_id: null,
      recorded_by: ops.id,
    });
    const audit = await db.query(
      `select action from public.audit_log where entity_id = $1 order by at`,
      [jobId],
    );
    expect(audit.rows.map((r) => r.action)).toContain("work_unit.job_recorded");

    const queue = await loadUnbilledQueue(owner.client, owner.orgId, {
      upTo: UP_TO,
      billToToday: false,
      clientIds: [jobs.clientId],
    });
    const line = queue.clients[0]!.contracts[0]!.drafts[0]!.lines[0]!;
    expect(line.amountKobo).toBe(86_400_000n);
  });

  it("lets finance and the owner record, and refuses admin and hr", async () => {
    expect((await recordJob(finance.client, { quantity: 1 })).error).toBeNull();
    expect((await recordJob(owner.client, { quantity: 1 })).error).toBeNull();
    expect((await recordJob(adminUser.client)).error?.code).toBe(DENIED);
    expect((await recordJob(hr.client)).error?.code).toBe(DENIED);
    expect((await recordJob(other.client)).error?.code).toBe(DENIED);
  });

  it("never reaches another company's contract, job or worker through its own id", async () => {
    const theirs = (overrides: Record<string, unknown>) =>
      other.client.rpc("record_job", {
        p_organisation_id: other.orgId,
        p_contract_id: jobs.contractId,
        p_site_id: jobs.siteId,
        p_work_date: "2026-10-20",
        p_role: "Deep clean",
        p_band: "",
        p_quantity: 1,
        p_description: "Cross-company",
        ...overrides,
      });
    expect((await theirs({})).error?.code).toBe("P0002");
    const cancel = await other.client.rpc("cancel_job", {
      p_organisation_id: other.orgId,
      p_work_unit_id: jobId,
      p_reason: "Not ours",
    });
    expect(cancel.error?.code).toBe("P0002");
    const { data: theirRead } = await read(other.client, other.orgId);
    expect(JSON.stringify(theirRead)).not.toContain(jobs.contractId);

    // A worker of another company can't be named on our job.
    const { data: theirWorker, error } = await admin
      .from("workers")
      .insert({
        organisation_id: other.orgId,
        staff_id: "UB-OTHER-1",
        first_name: "Other",
        last_name: "Company",
        employment_type: "permanent",
        start_date: "2025-01-06",
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    const named = await ops.client.rpc("record_job", {
      p_organisation_id: owner.orgId,
      p_contract_id: jobs.contractId,
      p_site_id: jobs.siteId,
      p_work_date: "2026-10-20",
      p_role: "Deep clean",
      p_band: "",
      p_quantity: 1,
      p_description: "Named the wrong person",
      p_worker_id: theirWorker!.id,
    });
    expect(named.error?.code).toBe("MLJB8");
  });

  it("keeps a job on its contract's sites for the database owner too", async () => {
    await expect(
      db.query(
        `insert into public.work_units (
           organisation_id, contract_id, site_id, kind, work_date, unit, quantity_minutes,
           contract_type, billable, rate_role, rate_band, quantity, description, recorded_by
         ) values ($1, $2, $3, 'job', '2026-10-20', 'job', 0, 'per_job', true, 'Deep clean',
           'standard', 1, 'Another client''s site', $4)`,
        [owner.orgId, jobs.contractId, seed.marina.siteId, owner.id],
      ),
    ).rejects.toMatchObject({ code: "MLJB4" });
  });

  it("refuses a job on a manned_post contract", async () => {
    const { error } = await recordJob(ops.client, {
      contract: seed.coastline.contractId,
      site: seed.coastline.siteId,
    });
    expect(error?.code).toBe("MLJB1");
  });

  it("refuses a day in the future or before go-live", async () => {
    expect((await recordJob(ops.client, { date: addDays(lagosToday(), 1) })).error?.code).toBe(
      "MLJB3",
    );
    expect((await recordJob(ops.client, { date: "2026-08-31" })).error?.code).toBe("MLJB3");
  });

  it("refuses another client's site, a rate that isn't a job rate and a bad quantity", async () => {
    expect((await recordJob(ops.client, { site: seed.marina.siteId })).error?.code).toBe("MLJB4");
    expect((await recordJob(ops.client, { role: "Window clean" })).error?.code).toBe("MLJB5");
    expect((await recordJob(ops.client, { quantity: 0 })).error?.code).toBe("MLJB6");
    expect((await recordJob(ops.client, { quantity: 10_001 })).error?.code).toBe("MLJB6");
    expect((await recordJob(ops.client, { description: "See www.example.com" })).error?.code).toBe(
      "MLJB7",
    );
  });

  it("has no write grant on work_units for anyone", async () => {
    const { error } = await owner.client
      .from("work_units")
      .update({ description: "Changed" })
      .eq("id", jobId)
      .select("id");
    expect(error?.code).toBe(DENIED);
  });

  it("keeps shift work complete and a job free of shift columns", async () => {
    const shiftWithoutPost = await refusedInReplica(
      `insert into public.work_units (
         organisation_id, contract_id, site_id, shift_id, timesheet_line_id, worker_id, kind,
         work_date, unit, quantity_minutes, contract_type, billable, approved_decision_id
       ) values ($1, $2, $3, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'shift_post',
         '2026-10-20', 'shift', 480, 'manned_post', true, gen_random_uuid())`,
      [owner.orgId, seed.coastline.contractId, seed.coastline.siteId],
    );
    expect(shiftWithoutPost).toBe("23514");
    const jobWithPost = await refusedInReplica(
      `insert into public.work_units (
         organisation_id, contract_id, site_id, post_id, kind, work_date, unit, quantity_minutes,
         contract_type, billable, rate_role, rate_band, quantity, description, recorded_by
       ) values ($1, $2, $3, $4, 'job', '2026-10-20', 'job', 0, 'per_job', true, 'Deep clean',
         'standard', 1, 'A job on a post', $5)`,
      [owner.orgId, jobs.contractId, jobs.siteId, seed.coastline.nightPostId, owner.id],
    );
    expect(jobWithPost).toBe("23514");
    const jobOnMannedPost = await refusedInReplica(
      `insert into public.work_units (
         organisation_id, contract_id, site_id, kind, work_date, unit, quantity_minutes,
         contract_type, billable, rate_role, rate_band, quantity, description, recorded_by
       ) values ($1, $2, $3, 'job', '2026-10-20', 'job', 0, 'manned_post', true, 'Deep clean',
         'standard', 1, 'Wrong contract type', $4)`,
      [owner.orgId, seed.coastline.contractId, seed.coastline.siteId, owner.id],
    );
    expect(jobOnMannedPost).toBe("23514");
  });

  it("cancels a job once with a reason; it stays, never deleted or changed", async () => {
    expect(
      (
        await ops.client.rpc("cancel_job", {
          p_organisation_id: owner.orgId,
          p_work_unit_id: jobId,
          p_reason: "",
        })
      ).error?.code,
    ).toBe("MLJB7");
    expect(
      (
        await hr.client.rpc("cancel_job", {
          p_organisation_id: owner.orgId,
          p_work_unit_id: jobId,
          p_reason: "Recorded twice",
        })
      ).error?.code,
    ).toBe(DENIED);
    const { error } = await ops.client.rpc("cancel_job", {
      p_organisation_id: owner.orgId,
      p_work_unit_id: jobId,
      p_reason: "Recorded twice",
    });
    expect(error).toBeNull();
    const { rows } = await db.query(
      `select status, cancel_reason, cancelled_by::text, cancelled_at is not null as at
       from public.work_units where id = $1`,
      [jobId],
    );
    expect(rows[0]).toEqual({
      status: "cancelled",
      cancel_reason: "Recorded twice",
      cancelled_by: ops.id,
      at: true,
    });
    const again = await ops.client.rpc("cancel_job", {
      p_organisation_id: owner.orgId,
      p_work_unit_id: jobId,
      p_reason: "Again",
    });
    expect(again.error?.code).toBe("MLJB9");

    // The database owner can't delete or change it either.
    await expect(
      db.query("delete from public.work_units where id = $1", [jobId]),
    ).rejects.toMatchObject({
      code: "MLTA0",
    });
    await expect(
      db.query("update public.work_units set description = 'Changed' where id = $1", [jobId]),
    ).rejects.toMatchObject({ code: "MLTA0" });

    // A cancelled job is no longer unbilled.
    const { data } = await read(owner.client);
    expect(JSON.stringify(data)).not.toContain(jobId);
  });
});

describe("billed work is locked (the hook 6.2 makes real)", () => {
  it("reopen and dispute ask the hook before cancelling a Work Unit", async () => {
    // Slice TS.3: the single reopen's body is private.timesheet_reopen_apply, shared with bulk
    // reopen; the single reopen still runs it.
    const { rows: single } = await db.query<{ src: string }>(
      `select pg_get_functiondef('private.reopen_timesheet_line(uuid, uuid, text)'::regprocedure) as src`,
    );
    expect(single[0]!.src).toContain("private.timesheet_reopen_apply(");
    for (const fn of [
      "private.timesheet_reopen_apply(uuid, uuid, text, boolean)",
      "private.dispute_timesheet_line(uuid, text)",
      "private.cancel_job(uuid, uuid, text)",
      "private.work_units_guard()",
    ]) {
      const { rows } = await db.query<{ src: string }>(
        `select pg_get_functiondef('${fn}'::regprocedure) as src`,
      );
      expect(rows[0]!.src, fn).toContain("private.work_unit_billed(");
    }
    const { rows } = await db.query<{ billed: boolean }>(
      "select private.work_unit_billed($1, gen_random_uuid()) as billed",
      [owner.orgId],
    );
    expect(rows[0]!.billed).toBe(false);
    const ranges = await db.query(
      "select * from private.fixed_period_billed_ranges($1, gen_random_uuid())",
      [owner.orgId],
    );
    expect(ranges.rows).toEqual([]);
    // Signed-in users can't call either hook.
    const { rows: grants } = await db.query<{ ok: boolean }>(
      `select has_function_privilege('authenticated', 'private.work_unit_billed(uuid, uuid)', 'execute')
         or has_function_privilege('authenticated', 'private.fixed_period_billed_ranges(uuid, uuid)', 'execute') as ok`,
    );
    expect(grants[0]!.ok).toBe(false);
  });
});
