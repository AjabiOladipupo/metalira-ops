/**
 * Slice TS.3 (owner, 12 Dec 2026): "Reopen selected" on many approved timesheet days.
 *
 * - public.bulk_reopen_timesheet_lines reopens up to 500 approved days with one reason. Each day
 *   goes through the single reopen's own code (private.timesheet_reopen_apply), so a bulk reopen
 *   leaves exactly what the single Reopen leaves: the day pending with no Work Unit, a
 *   `reopened` decision with the reason and actor, the Work Unit cancelled naming it.
 * - Roles as the single reopen: owner, admin and ops_manager; hr, finance, a line manager,
 *   another company and anon are refused. Nobody reopens their own day.
 * - Skipped with a code: not approved (pending, rejected), a posted period (MLTA5), a payroll run
 *   in review, approved or released (in_run), on an invoice (MLINB), changed since the preview
 *   (the pinned latest decision), and another company's days (not_found).
 * - A dry run saves nothing; at most 500 days; one audit row a call with the run id; a day in a
 *   draft run says the run needs recalculating.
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
let octoberRunId: string;
const staff = {} as Record<Role, TestUser>;
const membership = {} as Record<Role, string>;

const CENTRE = "SRID=4326;POINT(3.3611 6.4474)";
const DAY = addDays(lagosToday(), -3);
/** In October's period (20 Sep to 19 Oct 2026), which the run below posts. */
const POSTED_DAY = "2026-10-05";
/** In November's period (20 Oct to 19 Nov 2026), whose run is put in review below. */
const REVIEW_DAY = "2026-11-05";
const REASON = "Client queried these hours";
const at = (day: string, time: string) => new Date(`${day}T${time}:00+01:00`);

let counter = 0;

async function seedRaw(sql: string, params: unknown[], setting?: string) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    if (setting) await db.query("select set_config($1, 'on', true)", [setting]);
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
      staff_id: `TBR-${String(counter).padStart(4, "0")}-${randomUUID().slice(0, 4)}`,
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

/** A manned-post shift on `day`, 07:00 to 19:00, triggers off. */
async function rostered(workerId: string, day: string) {
  const [contract, post, shift, assignment] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  const s = at(day, "07:00");
  const e = at(day, "19:00");
  await seedRaw(
    `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
     values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
    [contract, owner.orgId, randomUUID(), `TBR-${contract.slice(0, 8)}`],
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
  work_unit_id: string | null;
  exceptions: string[];
  needs_review: boolean;
}

async function lineNow(lineId: string): Promise<Line> {
  const { rows } = await db.query<Line>(
    `select id, status, worked_minutes, ot_minutes, work_unit_id, exceptions, needs_review
     from public.timesheet_lines where id = $1`,
    [lineId],
  );
  return rows[0]!;
}

/** A clean day 07:00 to 19:00 (12 hours), refreshed and, unless asked, approved by the owner. */
async function day(
  options: { workerId?: string; date?: string; approve?: boolean } = {},
): Promise<{ line: Line; workerId: string }> {
  const date = options.date ?? DAY;
  const workerId = options.workerId ?? (await addWorker());
  const assignment = await rostered(workerId, date);
  await punchAt(workerId, assignment, "in", at(date, "07:00"));
  await punchAt(workerId, assignment, "out", at(date, "19:00"));
  const refreshed = await owner.client.rpc("refresh_timesheet_lines", {
    p_organisation_id: owner.orgId,
    p_from: date,
    p_to: date,
  });
  expect(refreshed.error).toBeNull();
  const { rows } = await db.query<{ id: string }>(
    "select id from public.timesheet_lines where shift_assignment_id = $1",
    [assignment],
  );
  expect(rows).toHaveLength(1);
  const lineId = rows[0]!.id;
  if (options.approve ?? true) {
    const approved = await owner.client.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: lineId,
    });
    expect(approved.error).toBeNull();
  }
  return { line: await lineNow(lineId), workerId };
}

interface BulkResult {
  dry_run: boolean;
  done: {
    line_id: string;
    worker_name: string;
    site_name: string;
    work_date: string;
    pin: string;
    before: { worked_minutes: number; ot_minutes: number };
    after: { worked_minutes: number; ot_minutes: number };
    work_unit: boolean;
    billable: boolean | null;
    run_in_draft: boolean;
  }[];
  skipped: { line_id: string; code: string; worker_name?: string | null }[];
}

const bulk = (
  client: Client,
  ids: string[],
  args: Partial<{
    dryRun: boolean;
    reason: string;
    orgId: string;
    runId: string;
    pins: Record<string, string>;
  }> = {},
) =>
  client.rpc("bulk_reopen_timesheet_lines", {
    p_organisation_id: args.orgId ?? owner.orgId,
    p_line_ids: ids,
    p_reason: args.reason ?? REASON,
    p_dry_run: args.dryRun ?? false,
    ...(args.runId ? { p_run_id: args.runId } : {}),
    ...(args.pins ? { p_pins: args.pins } : {}),
  });

const result = (data: unknown) => data as BulkResult;
const codeOf = (r: BulkResult, lineId: string) =>
  r.skipped.find((s) => s.line_id === lineId)?.code ?? null;

/** Everything a reopen touches for a day, ids replaced by what they are. */
async function effects(lineId: string) {
  const line = await lineNow(lineId);
  const decisions = await db.query<{
    id: string;
    decision: string;
    reason: string | null;
    actor_id: string;
    worked_minutes: number;
    ot_minutes: number;
  }>(
    `select id, decision, reason, actor_id, worked_minutes, ot_minutes
     from public.timesheet_decisions where line_id = $1 order by seq`,
    [lineId],
  );
  const units = await db.query<{
    status: string;
    cancelled_by_decision_id: string | null;
    quantity_minutes: number;
    ot_minutes: number;
    billable: boolean;
  }>(
    `select status, cancelled_by_decision_id, quantity_minutes, ot_minutes, billable
     from public.work_units where timesheet_line_id = $1 order by created_at`,
    [lineId],
  );
  const lastDecision = decisions.rows.at(-1)?.id ?? null;
  return {
    line: {
      status: line.status,
      worked_minutes: line.worked_minutes,
      ot_minutes: line.ot_minutes,
      work_unit_id: line.work_unit_id,
      exceptions: line.exceptions,
      needs_review: line.needs_review,
    },
    decisions: decisions.rows.map((d) => ({
      decision: d.decision,
      reason: d.reason,
      actor_id: d.actor_id,
      worked_minutes: d.worked_minutes,
      ot_minutes: d.ot_minutes,
    })),
    units: units.rows.map((u) => ({
      status: u.status,
      cancelledByLast:
        u.cancelled_by_decision_id !== null && u.cancelled_by_decision_id === lastDecision,
      quantity_minutes: u.quantity_minutes,
      ot_minutes: u.ot_minutes,
      billable: u.billable,
    })),
  };
}

/** An off-cycle run in draft (copied from October's) whose payslip sources hold the day. */
async function offCycleDraftHolding(lineId: string, workerId: string): Promise<string> {
  const runId = randomUUID();
  await seedRaw(
    `insert into public.payroll_runs (id, organisation_id, kind, status, period_start,
       period_end, pay_date, rule_set_id, prepared_by, off_cycle_reason, off_cycle_note)
     select $1, organisation_id, 'off_cycle', 'draft', period_start, period_end, pay_date,
       rule_set_id, prepared_by, 'missed_worker', 'Missed worker'
     from public.payroll_runs where id = $2`,
    [runId, octoberRunId],
  );
  await seedRaw(
    `insert into public.payslip_sources (organisation_id, payslip_id, run_id, worker_id,
       source_kind, source_id, from_date, to_date, off_day, line_positions, stands)
     values ($1, gen_random_uuid(), $2, $3, 'timesheet_line', $4, $5, $5, false, '{1}', true)`,
    [owner.orgId, runId, workerId, lineId, DAY],
  );
  return runId;
}

async function bulkAuditRows(): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.audit_log
     where organisation_id = $1 and action = 'timesheet.bulk_reopened'`,
    [owner.orgId],
  );
  return rows[0]!.n;
}

async function decisionCount(lineId: string): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
    "select count(*)::text as n from public.timesheet_decisions where line_id = $1",
    [lineId],
  );
  return Number(rows[0]!.n);
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("ts3-owner", "Bulk Reopen Org");
  other = await createTenantUser("ts3-other", "Bulk Reopen Other Org");
  for (const role of ["admin", "hr", "finance", "ops_manager", "line_manager"] as const) {
    staff[role] = await createTestUser(`ts3-${role}`);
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
    p_name: "Bulk reopen client",
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@client.example",
  });
  expect(error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({
      organisation_id: owner.orgId,
      client_id: clientId!,
      name: "Bulk reopen site",
      centre: CENTRE,
    } as never)
    .select("id")
    .single();
  expect(site.error).toBeNull();
  siteId = site.data!.id;

  // October prepared, submitted and approved: its days are posted.
  const run = await seedPayrollRun(admin, owner, { submit: true });
  octoberRunId = run.runId;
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

  // November prepared and submitted, not approved: in review.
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
});

afterAll(async () => {
  await db?.end();
});

describe("bulk_reopen_timesheet_lines: the same as the single reopen", () => {
  it("leaves exactly what the single Reopen leaves: decision, Work Unit and day", async () => {
    const single = await day();
    const many = await day();
    const viaSingle = await staff.ops_manager.client.rpc("reopen_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: single.line.id,
      p_reason: REASON,
    });
    expect(viaSingle.error).toBeNull();
    const viaBulk = await bulk(staff.ops_manager.client, [many.line.id]);
    expect(viaBulk.error).toBeNull();
    const r = result(viaBulk.data);
    expect(r.done.map((d) => d.line_id)).toEqual([many.line.id]);
    expect(r.done[0]).toMatchObject({
      before: { worked_minutes: 720, ot_minutes: 0 },
      after: { worked_minutes: 720, ot_minutes: 0 },
      work_unit: true,
      billable: true,
      site_name: "Bulk reopen site",
    });

    const a = await effects(single.line.id);
    const b = await effects(many.line.id);
    expect(b).toEqual(a);
    expect(b.line).toMatchObject({ status: "pending", work_unit_id: null, worked_minutes: 720 });
    expect(b.decisions.map((d) => d.decision)).toEqual(["approved", "reopened"]);
    expect(b.decisions[1]).toMatchObject({ reason: REASON, actor_id: staff.ops_manager.id });
    expect(b.units).toEqual([
      expect.objectContaining({ status: "cancelled", cancelledByLast: true }),
    ]);
  });

  it("approving again makes a new Work Unit, as after a single reopen", async () => {
    const d = await day();
    expect((await bulk(owner.client, [d.line.id])).error).toBeNull();
    const again = await staff.admin.client.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: d.line.id,
    });
    expect(again.error).toBeNull();
    const after = await effects(d.line.id);
    expect(after.units.map((u) => u.status)).toEqual(["cancelled", "approved"]);
    expect(after.line.status).toBe("approved");
  });

  it("writes one audit row a call with the counts, the reason and the run id", async () => {
    const one = await day();
    const two = await day();
    const runId = randomUUID();
    const { error } = await bulk(owner.client, [one.line.id, two.line.id], { runId });
    expect(error).toBeNull();
    const { rows } = await db.query<{ after: Record<string, unknown>; reason: string }>(
      `select after, reason from public.audit_log
       where organisation_id = $1 and action = 'timesheet.bulk_reopened'
         and after ->> 'run_id' = $2`,
      [owner.orgId, runId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reason).toBe(REASON);
    expect(rows[0]!.after).toMatchObject({ reopened: 2, skipped: 0, work_units_cancelled: 2 });
  });

  it("a dry run changes nothing and gives each day's pin", async () => {
    const d = await day();
    const before = await effects(d.line.id);
    const auditBefore = await bulkAuditRows();
    const { data, error } = await bulk(owner.client, [d.line.id], { dryRun: true });
    expect(error).toBeNull();
    const r = result(data);
    expect(r.dry_run).toBe(true);
    expect(r.done).toHaveLength(1);
    const { rows } = await db.query<{ id: string }>(
      "select id from public.timesheet_decisions where line_id = $1 order by seq desc limit 1",
      [d.line.id],
    );
    expect(r.done[0]!.pin).toBe(rows[0]!.id);
    expect(await effects(d.line.id)).toEqual(before);
    expect(await bulkAuditRows()).toBe(auditBefore);
  });
});

describe("bulk_reopen_timesheet_lines: skips", () => {
  it("skips days that aren't approved: pending, rejected", async () => {
    const pending = await day({ approve: false });
    const rejected = await day({ approve: false });
    const rej = await owner.client.rpc("reject_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: rejected.line.id,
      p_reason: "No gate book entry",
    });
    expect(rej.error).toBeNull();
    const { data, error } = await bulk(owner.client, [pending.line.id, rejected.line.id]);
    expect(error).toBeNull();
    const r = result(data);
    expect(r.done).toEqual([]);
    expect(codeOf(r, pending.line.id)).toBe("not_approved");
    expect(codeOf(r, rejected.line.id)).toBe("not_approved");
    expect((await lineNow(rejected.line.id)).status).toBe("rejected");
  });

  it("skips a day in a posted period (MLTA5)", async () => {
    const posted = await day({ date: POSTED_DAY, approve: false });
    await seedRaw("update public.timesheet_lines set status = 'approved' where id = $1", [
      posted.line.id,
    ]);
    const { data, error } = await bulk(owner.client, [posted.line.id]);
    expect(error).toBeNull();
    expect(codeOf(result(data), posted.line.id)).toBe("posted");
    expect(await decisionCount(posted.line.id)).toBe(0);
    // The single reopen refuses it the same way.
    const single = await owner.client.rpc("reopen_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: posted.line.id,
      p_reason: REASON,
    });
    expect(single.error?.code).toBe("MLTA5");
  });

  it("skips a day whose period's regular run is in review, and a day a run holds", async () => {
    const review = await day({ date: REVIEW_DAY });
    const held = await day();
    // The held day is a payslip source of an off-cycle run, added while the run is a draft and
    // then submitted (triggers and keys off): in review, though not its period's regular run.
    const heldRun = await offCycleDraftHolding(held.line.id, held.workerId);
    await seedRaw(
      `update public.payroll_runs
       set status = 'review', submitted_at = now(), submitted_by = $2
       where id = $1`,
      [heldRun, owner.id],
    );
    const first = await bulk(owner.client, [review.line.id]);
    expect(first.error).toBeNull();
    expect(codeOf(result(first.data), review.line.id)).toBe("in_run");
    const second = await bulk(owner.client, [held.line.id]);
    expect(second.error).toBeNull();
    expect(codeOf(result(second.data), held.line.id)).toBe("in_run");
    expect((await lineNow(review.line.id)).status).toBe("approved");
    expect((await lineNow(held.line.id)).status).toBe("approved");
  });

  it("skips a day on a posted invoice (MLINB), as the single reopen refuses it", async () => {
    const d = await day();
    const unit = (await lineNow(d.line.id)).work_unit_id!;
    const invoice = randomUUID();
    const line = randomUUID();
    const W_ON = "metalira.invoice_write";
    await seedRaw(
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
    await seedRaw(
      `insert into public.invoice_lines (id, organisation_id, invoice_id, position, kind,
         description, source_summary, unit, quantity, unit_rate_kobo, amount_kobo, vatable,
         service_type, wht_rate_bps, expected_wht_kobo, manual_quantity, manual_reason)
       values ($1, $2, $3, 1, 'manual', 'Guarding', 'One shift', 'manual', '1', 0, 0, false,
         'services', 0, 0, 1, 'Test line')`,
      [line, owner.orgId, invoice],
      W_ON,
    );
    await seedRaw(
      `insert into public.invoice_line_sources (organisation_id, invoice_id, line_id,
         contract_id, kind, work_unit_id, part, minutes, stands)
       values ($1, $2, $3, gen_random_uuid(), 'work_unit', $4, 'normal', 720, true)`,
      [owner.orgId, invoice, line, unit],
      W_ON,
    );
    await seedRaw(
      `update public.invoices
       set lifecycle = 'posted', number = 'INV-9301', number_value = 9301,
         issue_date = '2026-12-01', due_date = '2026-12-31', terms_days = 30,
         organisation_bank_account_id = gen_random_uuid(), posted_by = $3, posted_at = now(),
         supplier_legal_name = 'Supplier Ltd', client_legal_name = 'Client Ltd',
         supplier_tin = '12345678-0001'
       where organisation_id = $1 and id = $2`,
      [owner.orgId, invoice, owner.id],
      W_ON,
    );
    const { data, error } = await bulk(owner.client, [d.line.id]);
    expect(error).toBeNull();
    expect(codeOf(result(data), d.line.id)).toBe("billed");
    expect((await lineNow(d.line.id)).status).toBe("approved");
    const single = await owner.client.rpc("reopen_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: d.line.id,
      p_reason: REASON,
    });
    expect(single.error?.code).toBe("MLINB");
  });

  it("skips one's own day, as the single reopen refuses it (MLTA1)", async () => {
    const self = await createTestUser("ts3-ops-self");
    const selfWorker = await addWorker();
    const { error: memberError } = await admin.from("memberships").insert({
      organisation_id: owner.orgId,
      user_id: self.id,
      role: "ops_manager",
      worker_id: selfWorker,
    });
    expect(memberError).toBeNull();
    const d = await day({ workerId: selfWorker });
    const { data, error } = await bulk(self.client, [d.line.id]);
    expect(error).toBeNull();
    expect(codeOf(result(data), d.line.id)).toBe("own");
    const single = await self.client.rpc("reopen_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: d.line.id,
      p_reason: REASON,
    });
    expect(single.error?.code).toBe("MLTA1");
    expect((await lineNow(d.line.id)).status).toBe("approved");
  });

  it("skips a day changed since the preview, and reopens one that wasn't", async () => {
    const changed = await day();
    const steady = await day();
    const preview = result(
      (await bulk(owner.client, [changed.line.id, steady.line.id], { dryRun: true })).data,
    );
    const pins = Object.fromEntries(preview.done.map((d) => [d.line_id, d.pin]));
    expect(Object.keys(pins)).toHaveLength(2);
    // Someone reopens and approves the day again in between: its latest decision moves on.
    expect((await bulk(staff.admin.client, [changed.line.id])).error).toBeNull();
    const again = await staff.admin.client.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: changed.line.id,
    });
    expect(again.error).toBeNull();
    const before = await decisionCount(changed.line.id);
    const { data, error } = await bulk(owner.client, [changed.line.id, steady.line.id], { pins });
    expect(error).toBeNull();
    const r = result(data);
    expect(codeOf(r, changed.line.id)).toBe("changed");
    expect(r.done.map((d) => d.line_id)).toEqual([steady.line.id]);
    expect(await decisionCount(changed.line.id)).toBe(before);
    expect((await lineNow(changed.line.id)).status).toBe("approved");
    // A day missing from the pins is changed too.
    const third = await day();
    const missing = await bulk(owner.client, [third.line.id], { pins: {} });
    expect(codeOf(result(missing.data), third.line.id)).toBe("changed");
  });

  it("says when a reopened day is in a draft payroll run", async () => {
    const d = await day();
    await offCycleDraftHolding(d.line.id, d.workerId);
    const other = await day();
    const { data, error } = await bulk(owner.client, [d.line.id, other.line.id], {
      dryRun: true,
    });
    expect(error).toBeNull();
    const done = Object.fromEntries(result(data).done.map((x) => [x.line_id, x]));
    expect(done[d.line.id]).toMatchObject({ run_in_draft: true });
    expect(done[other.line.id]).toMatchObject({ run_in_draft: false });
  });
});

describe("bulk_reopen_timesheet_lines: who and how many", () => {
  it("owner, admin and ops_manager reopen; hr, finance, a line manager and anon are refused", async () => {
    for (const client of [owner.client, staff.admin.client, staff.ops_manager.client]) {
      const d = await day();
      const { data, error } = await bulk(client, [d.line.id]);
      expect(error).toBeNull();
      expect(result(data).done).toHaveLength(1);
    }
    const reportee = await day({ workerId: await addWorker(membership.line_manager) });
    for (const role of ["hr", "finance", "line_manager"] as const) {
      const { error } = await bulk(staff[role].client, [reportee.line.id]);
      expect(error?.code, role).toBe("42501");
    }
    const anon = await bulk(anonClient(), [reportee.line.id]);
    expect(anon.error).not.toBeNull();
    expect((await lineNow(reportee.line.id)).status).toBe("approved");
  });

  it("another company's days are refused or not found", async () => {
    const d = await day();
    const outsider = await bulk(other.client, [d.line.id]);
    expect(outsider.error?.code).toBe("42501");
    const theirOrg = await bulk(other.client, [d.line.id], { orgId: other.orgId });
    expect(theirOrg.error).toBeNull();
    expect(result(theirOrg.data).skipped).toEqual([{ line_id: d.line.id, code: "not_found" }]);
    expect((await lineNow(d.line.id)).status).toBe("approved");
  });

  it("takes 1 to 500 days within 62 days of each other, and a plain reason", async () => {
    const d = await day();
    const empty = await bulk(owner.client, []);
    expect(empty.error?.code).toBe("22023");
    const many = Array.from({ length: 500 }, () => randomUUID());
    const atCap = await bulk(owner.client, many, { dryRun: true });
    expect(atCap.error).toBeNull();
    expect(result(atCap.data).skipped).toHaveLength(500);
    const over = await bulk(owner.client, [...many, d.line.id]);
    expect(over.error?.code).toBe("22023");
    const early = await day({ date: addDays(DAY, -70) });
    const apart = await bulk(owner.client, [early.line.id, d.line.id], { dryRun: true });
    expect(apart.error?.code).toBe("22023");
    const reason = await bulk(owner.client, [d.line.id], { reason: "see https://x.example" });
    expect(reason.error?.code).toBe("MLTA4");
    const blank = await bulk(owner.client, [d.line.id], { reason: "  " });
    expect(blank.error?.code).toBe("MLTA4");
    expect((await lineNow(d.line.id)).status).toBe("approved");
  });
});

describe("a custom role hiding Timesheets", () => {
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
    member = await createTestUser("ts3-no-timesheets");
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

  it("refuses bulk reopen, the preview included (MLAR1)", async () => {
    const d = await day();
    expect((await bulk(member.client, [d.line.id], { dryRun: true })).error?.code).toBe("MLAR1");
    expect((await bulk(member.client, [d.line.id])).error?.code).toBe("MLAR1");
    expect((await lineNow(d.line.id)).status).toBe("approved");
  });
});
