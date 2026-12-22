/**
 * Slice 12.4 "People not paid through payroll" (docs/PHASE_12.md) against the real database, with
 * the real engine for the runs:
 * - dated versions by pay-cycle start, insert-only, written only by the owner, a super admin or HR
 *   through one function; never on one's own record (a linked manager login included), never
 *   through Lira; one audit row the admins' audit log hides;
 * - a run leaves the person out and lists them by name with the reason; a company with nobody left
 *   out gives the same inputs document as before;
 * - approval refuses when who is left out changed after the run was worked out;
 * - no start in a cycle whose run is submitted, approved or released; off-cycle runs, items and
 *   payslips refuse someone left out; loan instalments pause and resume.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import {
  approveRunSpec,
  createOffCycleRunSpec,
  createRunSpec,
  previewCreateOffCycleRun,
  recalculateRunSpec,
  submitRunSpec,
} from "@/server/payroll/runs";
import { loadLeftOut, payExclusionSchema } from "@/server/payroll/pay-exclusions";
import type { Database } from "@/types/db";

import { giveBankDetails } from "./helpers/payout";
import { addPayrollWorker } from "./helpers/payroll";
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

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let hr: TestUser;
let finance: TestUser;
let plainAdmin: TestUser;
let ops: TestUser;
let other: TenantUser;
/** Three pay cycles: two finished ones and the current one. */
let first: { start: string; end: string };
let second: { start: string; end: string };
let current: { start: string; end: string };
let musa = "";
let ada = "";

const ctxOf = (user: TestUser, role: Role, orgId = owner.orgId) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: orgId,
  role,
});

function shift(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 + months, d)).toISOString().slice(0, 10);
}

async function period(date: string): Promise<{ start: string; end: string }> {
  const { data, error } = await owner.client.rpc("payroll_period", {
    p_organisation_id: owner.orgId,
    p_date: date,
  });
  expect(error).toBeNull();
  return { start: data![0]!.period_start, end: data![0]!.period_end };
}

const exclude = (
  client: Client,
  workerId: string,
  from: string,
  over: { excluded?: boolean; reason?: string; orgId?: string; dryRun?: boolean } = {},
) =>
  client.rpc("set_worker_pay_exclusion", {
    p_organisation_id: over.orgId ?? owner.orgId,
    p_worker_id: workerId,
    p_excluded: over.excluded ?? true,
    p_effective_from: from,
    p_reason: over.reason ?? "Paid by the head office",
    p_dry_run: over.dryRun ?? false,
  });

const code = (r: { error: { code: string } | null }) => r.error?.code ?? null;

async function inputs(client: Client, start: string, orgId = owner.orgId) {
  const { data, error } = await client.rpc("payroll_inputs", {
    p_organisation_id: orgId,
    p_period_start: start,
  });
  expect(error).toBeNull();
  return data as unknown as {
    workers: { worker_id: string }[];
    excluded?: { worker_id: string; since: string }[];
  };
}

async function paidOn(runId: string): Promise<string[]> {
  const { data, error } = await admin.from("payslips").select("worker_id").eq("run_id", runId);
  expect(error).toBeNull();
  return data!.map((p) => p.worker_id).sort();
}

async function acknowledgeAll(runId: string) {
  const { data } = await admin
    .from("payroll_anomalies")
    .select("id, severity, code")
    .eq("run_id", runId)
    .is("acknowledged_at", null);
  expect(data!.filter((a) => a.severity === "blocking")).toEqual([]);
  if (data!.length === 0) return;
  const ack = await hr.client.rpc("acknowledge_payroll_anomalies", {
    p_organisation_id: owner.orgId,
    p_run_id: runId,
    p_anomaly_ids: data!.map((a) => a.id),
  });
  expect(ack.error).toBeNull();
}

const submit = (runId: string) =>
  hr.client.rpc("submit_payroll_run", { p_organisation_id: owner.orgId, p_run_id: runId });

async function worker(firstName: string): Promise<string> {
  const { workerId } = await addPayrollWorker(admin, owner.orgId, { first_name: firstName });
  await giveBankDetails(admin, owner.orgId, workerId);
  return workerId;
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("px-owner", "Pay Exclusion Co");
  other = await createTenantUser("px-other", "Other Exclusion Co");
  hr = await createTestUser("px-hr");
  finance = await createTestUser("px-finance");
  plainAdmin = await createTestUser("px-admin");
  ops = await createTestUser("px-ops");
  for (const [user, role] of [
    [hr, "hr"],
    [finance, "finance"],
    [plainAdmin, "admin"],
    [ops, "ops_manager"],
  ] as const) {
    const made = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(made.error).toBeNull();
  }
  current = await period(new Date().toISOString().slice(0, 10));
  second = await period(shift(current.start, -1));
  first = await period(shift(current.start, -2));
  musa = await worker("Musa");
  ada = await worker("Ada");
});

afterAll(async () => {
  await db?.end();
});

describe("who may say it, and how", () => {
  it("nobody is left out to start with, and the inputs say nothing about it", async () => {
    const doc = await inputs(hr.client, first.start);
    expect(doc.workers.map((w) => w.worker_id).sort()).toEqual([musa, ada].sort());
    expect("excluded" in doc).toBe(false);
    expect(await loadLeftOut(hr.client, owner.orgId, first.start, null)).toEqual([]);
  });

  it("only the owner, a super admin or HR changes it", async () => {
    for (const user of [finance, plainAdmin, ops, other]) {
      expect(code(await exclude(user.client, musa, first.start))).toBe("42501");
    }
    // Another company's owner, naming their own company, finds nobody.
    const mixed = await exclude(other.client, musa, first.start, { orgId: other.orgId });
    expect(mixed.error).not.toBeNull();
    // A preview checks the same and saves nothing.
    const dry = await exclude(hr.client, musa, first.start, { dryRun: true });
    expect(dry.error).toBeNull();
    const { count } = await admin
      .from("worker_pay_exclusions")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", owner.orgId);
    expect(count).toBe(0);
  });

  it("never through Lira: the header a Lira card sends is refused, for a change and a settlement", async () => {
    await db.query("begin");
    try {
      await db.query("select set_config('request.headers', $1, true)", [
        JSON.stringify({ "x-metalira-lira-card": owner.orgId }),
      ]);
      for (const [sql, args] of [
        [
          "select public.set_worker_pay_exclusion($1, $2, true, $3, 'Paid elsewhere')",
          [owner.orgId, musa, first.start],
        ],
        [
          "select public.settle_worker_pay($1, $2, 'Paid in cash', p_days => array[$3::date])",
          [owner.orgId, musa, first.start],
        ],
      ] as const) {
        await db.query("savepoint card");
        await expect(db.query(sql, [...args])).rejects.toMatchObject({ code: "MLNP0" });
        await db.query("rollback to savepoint card");
      }
    } finally {
      await db.query("rollback");
    }
  });

  it("starts on the first day of a pay cycle, with a plain reason", async () => {
    const day = new Date(Date.parse(first.start) + 86_400_000).toISOString().slice(0, 10);
    expect(code(await exclude(hr.client, musa, day))).toBe("MLNP2");
    expect(code(await exclude(hr.client, musa, shift(current.start, -14)))).toBe("MLNP2");
    expect(code(await exclude(hr.client, musa, first.start, { reason: "x" }))).toBe("MLNP2");
    expect(
      code(await exclude(hr.client, musa, first.start, { reason: "Pays to 0123456789 now" })),
    ).toBe("MLNP2");
    // Nothing hidden in what an approver reads: zero width, right to left, a line separator.
    for (const hidden of ["\u200b", "\u202e", "\u2066", "\u00ad", "\u2028"]) {
      const reason = `Paid by${hidden} head office`;
      expect(code(await exclude(hr.client, musa, first.start, { reason }))).toBe("MLNP2");
      expect(
        payExclusionSchema.safeParse({
          workerId: musa,
          excluded: "true",
          effectiveFrom: first.start,
          reason,
        }).success,
      ).toBe(false);
    }
    expect(code(await exclude(hr.client, musa, first.start, { excluded: false }))).toBe("MLNP4");
  });

  it("never on one's own record, a linked manager login included", async () => {
    const me = await createTestUser("px-linked");
    const { workerId } = await addPayrollWorker(admin, owner.orgId, {
      first_name: "Linked",
      email: me.email,
      start_date: "2025-01-06",
    });
    const made = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: me.id,
      role: "hr",
    });
    expect(made.error).toBeNull();
    // A record added in the last week can't be linked: age its insert row.
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `update public.audit_log set at = now() - interval '8 days'
       where entity = 'workers' and entity_id = $1 and action = 'workers.insert'`,
      [workerId],
    );
    await db.query("commit");
    const link = await hr.client.rpc("start_manager_clock_link", {
      p_organisation_id: owner.orgId,
      p_worker_id: workerId,
    });
    expect(link.error).toBeNull();
    const accepted = await me.client.rpc("accept_manager_clock_link", {
      p_link_id: (link.data as unknown as { link_id: string }).link_id,
    });
    expect(accepted.error).toBeNull();
    expect(code(await exclude(me.client, workerId, first.start))).toBe("MLPOW");
    expect((await exclude(me.client, musa, first.start, { dryRun: true })).error).toBeNull();
    // A record that was theirs stays theirs after an unlink.
    const unlinked = await owner.client.rpc("unlink_manager_clock_link", {
      p_organisation_id: owner.orgId,
      p_worker_id: workerId,
    });
    expect(unlinked.error).toBeNull();
    expect(code(await exclude(me.client, workerId, first.start))).toBe("MLPOW");
    // Someone else may; the linked person is then left out of this suite's runs.
    expect((await exclude(hr.client, workerId, first.start)).error).toBeNull();
  });

  it("is written once: no edit, no delete, no direct write, and one hidden audit row", async () => {
    const { data } = await hr.client
      .from("worker_pay_exclusions")
      .select("id, version, excluded, effective_from, reason, created_by")
      .eq("organisation_id", owner.orgId);
    expect(data).toHaveLength(1);
    expect(data![0]).toMatchObject({
      version: 1,
      excluded: true,
      effective_from: first.start,
      created_by: hr.id,
    });
    const id = data![0]!.id;
    for (const sql of [
      "update public.worker_pay_exclusions set reason = 'Other words' where id = $1",
      "delete from public.worker_pay_exclusions where id = $1",
    ]) {
      await expect(db.query(sql, [id])).rejects.toMatchObject({ code: "MLNP1" });
    }
    const direct = await hr.client.from("worker_pay_exclusions").insert({
      organisation_id: owner.orgId,
      worker_id: musa,
      version: 1,
      excluded: true,
      effective_from: first.start,
      reason: "Direct",
      created_by: hr.id,
    } as never);
    expect(direct.error?.code).toBe("42501");
    // Payroll readers see it; the others don't.
    const seen = async (c: Client) =>
      (await c.from("worker_pay_exclusions").select("id").eq("id", id)).data?.length ?? 0;
    expect(await seen(finance.client)).toBe(1);
    expect(await seen(plainAdmin.client)).toBe(0);
    expect(await seen(ops.client)).toBe(0);
    expect(await seen(other.client)).toBe(0);
    const audit = async (c: Client) =>
      (await c.from("audit_log").select("action, actor_id").eq("entity_id", id)).data ?? [];
    expect(await audit(owner.client)).toEqual([
      { action: "payroll.exclusion_started", actor_id: hr.id },
    ]);
    expect(await audit(plainAdmin.client)).toEqual([]);
  });
});

describe("a pay run", () => {
  let firstRun = "";
  let secondRun = "";
  let loan = "";

  it("pays everyone paid here, and starts a loan's instalments", async () => {
    const made = await runMutation(ctxOf(hr, "hr"), createRunSpec, { periodStart: first.start });
    firstRun = made.runId;
    const adj = await hr.client.rpc("add_payroll_adjustment", {
      p_organisation_id: owner.orgId,
      p_run_id: firstRun,
      p_worker_id: musa,
      p_kind: "deduction",
      p_label: "Loan",
      p_amount_kobo: "500000",
      p_reason: "Staff loan",
      p_pensionable: false,
      p_taxable: false,
      p_instalments: 3,
      p_deduction_basis: "loan_or_advance",
    } as never);
    expect(adj.error).toBeNull();
    loan = adj.data as unknown as string;
    expect(loan).toBeTruthy();
    await runMutation(ctxOf(hr, "hr"), recalculateRunSpec, { runId: firstRun });
    expect(await paidOn(firstRun)).toEqual([musa, ada].sort());
  });

  it("refuses to leave out someone the draft holds an item for", async () => {
    expect(code(await exclude(hr.client, musa, first.start))).toBe("MLNP6");
  });

  it("refuses to submit, then to approve, once who is left out has changed", async () => {
    expect((await exclude(hr.client, ada, first.start)).error).toBeNull();
    const { data: marked } = await admin
      .from("payroll_runs")
      .select("needs_recalculation")
      .eq("id", firstRun)
      .single();
    expect(marked!.needs_recalculation).toBe(true);
    await acknowledgeAll(firstRun);
    expect((await submit(firstRun)).error).not.toBeNull();
    expect((await exclude(hr.client, ada, first.start, { excluded: false })).error).toBeNull();
    await runMutation(ctxOf(hr, "hr"), recalculateRunSpec, { runId: firstRun });
    await acknowledgeAll(firstRun);
    await runMutation(ctxOf(hr, "hr"), submitRunSpec, { runId: firstRun });

    // Submitted: nobody can be left out of it, or of anything before a later cycle.
    expect(code(await exclude(hr.client, ada, first.start))).toBe("MLNP3");
    // Nor put back while it waits: it goes back to HR first.
    const linked = (await inputs(hr.client, first.start)).excluded![0]!.worker_id;
    expect(code(await exclude(hr.client, linked, first.start, { excluded: false }))).toBe("MLNP3");
    // Whatever writes one all the same (here the table's owner), the approval refuses.
    await db.query(
      `insert into public.worker_pay_exclusions
         (organisation_id, worker_id, version, excluded, effective_from, reason, created_by)
       values ($1, $2, 2, false, $3, 'Back on the payroll', $4)`,
      [owner.orgId, linked, first.start, hr.id],
    );
    await expect(
      runMutation(ctxOf(finance, "finance"), approveRunSpec, { runId: firstRun }),
    ).rejects.toThrow();
    // Straight at the database, with a check naming the run's own hash.
    const { data: run } = await admin
      .from("payroll_runs")
      .select("inputs_sha256")
      .eq("id", firstRun)
      .single();
    const now = await admin.rpc("payroll_clock");
    await admin.rpc("record_payroll_approval_check", {
      p_organisation_id: owner.orgId,
      p_run_id: firstRun,
      p_actor: finance.id,
      p_inputs_sha256: run!.inputs_sha256!,
      p_read_started_at: now.data!,
    });
    const straight = await finance.client.rpc("approve_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: firstRun,
    });
    expect(straight.error?.code).toBe("MLPRF");

    // Returned, set again and worked out again, it goes through and keeps who was left out.
    const back = await finance.client.rpc("return_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: firstRun,
      p_reason: "Who is paid here changed",
    });
    expect(back.error).toBeNull();
    expect((await exclude(hr.client, linked, first.start)).error).toBeNull();
    await runMutation(ctxOf(hr, "hr"), recalculateRunSpec, { runId: firstRun });
    await acknowledgeAll(firstRun);
    await runMutation(ctxOf(hr, "hr"), submitRunSpec, { runId: firstRun });
    await runMutation(ctxOf(finance, "finance"), approveRunSpec, { runId: firstRun });
    expect(await paidOn(firstRun)).toEqual([musa, ada].sort());
    const left = await loadLeftOut(finance.client, owner.orgId, first.start, firstRun);
    expect(left.map((p) => [p.workerId, p.name, p.reason])).toEqual([
      [linked, "Linked Ibrahim", "Paid by the head office"],
    ]);
    const { data: kept } = await admin
      .from("audit_log")
      .select("after")
      .eq("entity_id", firstRun)
      .eq("action", "payroll.run_left_out");
    expect(kept).toHaveLength(1);
    expect(JSON.stringify(kept![0]!.after)).toContain(linked);
  });

  it("refuses a start in an approved cycle and lists the later one's names", async () => {
    expect(code(await exclude(hr.client, musa, first.start))).toBe("MLNP3");
    expect((await exclude(owner.client, musa, second.start)).error).toBeNull();
    const made = await runMutation(ctxOf(hr, "hr"), createRunSpec, { periodStart: second.start });
    secondRun = made.runId;
    // Left out, their loan instalment waits.
    expect(await paidOn(secondRun)).toEqual([ada]);
    const { data: items } = await admin
      .from("payroll_adjustments")
      .select("id")
      .eq("run_id", secondRun)
      .eq("worker_id", musa);
    expect(items).toEqual([]);
    const left = await loadLeftOut(hr.client, owner.orgId, second.start, secondRun);
    expect(left.map((p) => p.name).sort()).toEqual(["Linked Ibrahim", "Musa Ibrahim"]);
    for (const c of [plainAdmin.client, ops.client, other.client]) {
      const refused = await c.rpc("payroll_left_out", {
        p_organisation_id: owner.orgId,
        p_period_start: second.start,
      });
      expect(refused.error?.code).toBe("42501");
    }
  });

  it("refuses them on an item, a payslip and an off-cycle run of that cycle", async () => {
    const adj = await hr.client.rpc("add_payroll_adjustment", {
      p_organisation_id: owner.orgId,
      p_run_id: secondRun,
      p_worker_id: musa,
      p_kind: "earning",
      p_label: "Bonus",
      p_amount_kobo: "100000",
      p_pensionable: false,
      p_taxable: true,
      p_instalments: 1,
      p_reason: "One-off",
    } as never);
    expect(adj.error?.code).toBe("MLNP7");
    // Payslips are written with the secret key: a copy of someone else's, for them, is refused.
    await expect(
      db.query(
        `insert into public.payslips
         select (jsonb_populate_record(s, jsonb_build_object(
           'id', gen_random_uuid(), 'worker_id', $2::uuid))).*
         from public.payslips s where s.run_id = $1 limit 1`,
        [secondRun, musa],
      ),
    ).rejects.toMatchObject({ code: "MLNP7" });
    await expect(
      previewCreateOffCycleRun(ctxOf(hr, "hr"), {
        periodStart: second.start,
        reason: "missed_worker",
        workerIds: [musa],
        payDate: second.end,
      } as never),
    ).rejects.toThrow(/isn't paid through Metalira/);
    const off = await hr.client.rpc("create_off_cycle_run", {
      p_organisation_id: owner.orgId,
      p_period_start: second.start,
      p_pay_date: second.end,
      p_reason: "missed_worker",
      p_note: "Left out",
      p_worker_ids: [musa],
    });
    // The guard on the run's own people, whoever makes the run.
    expect(off.error?.code).toBe("MLNP7");
    // Everything in that call is right but the person: for someone else it goes past this guard.
    const others = await hr.client.rpc("create_off_cycle_run", {
      p_organisation_id: owner.orgId,
      p_period_start: second.start,
      p_pay_date: second.end,
      p_reason: "one_off",
      p_note: "A bonus",
      p_worker_ids: [ada],
    });
    expect(others.error).toBeNull();
    const gone = await hr.client.rpc("discard_off_cycle_run", {
      p_organisation_id: owner.orgId,
      p_run_id: others.data as unknown as string,
      p_reason: "Only a check",
    } as never);
    expect(gone.error).toBeNull();
  });

  it("the person who set it can't approve the run it reaches", async () => {
    await acknowledgeAll(secondRun);
    await runMutation(ctxOf(hr, "hr"), submitRunSpec, { runId: secondRun });
    // The owner left Musa out of it, so the owner changed the run (MLPRE); Finance approves.
    await expect(
      runMutation(ctxOf(owner, "owner"), approveRunSpec, { runId: secondRun }),
    ).rejects.toThrow();
    await runMutation(ctxOf(finance, "finance"), approveRunSpec, { runId: secondRun });
  });

  it("paid here again, the next run pays them and the loan picks up where it stopped", async () => {
    // An end may go back into an approved cycle; nothing posted changes.
    expect((await exclude(hr.client, musa, current.start, { excluded: false })).error).toBeNull();
    const made = await runMutation(ctxOf(hr, "hr"), createRunSpec, {
      periodStart: current.start,
    });
    expect(await paidOn(made.runId)).toEqual([musa, ada].sort());
    const { data: items } = await admin
      .from("payroll_adjustments")
      .select("instalment_number, instalment_count, label")
      .eq("run_id", made.runId)
      .eq("worker_id", musa);
    expect(items).toEqual([{ instalment_number: 2, instalment_count: 3, label: "Loan" }]);
    expect(await paidOn(secondRun)).toEqual([ada]);
    // The second run still says who it left out.
    const left = await loadLeftOut(hr.client, owner.orgId, second.start, secondRun);
    expect(left.map((p) => p.name)).toContain("Musa Ibrahim");
  });

  it("a mistake in a cycle already paid is put right with a missed-worker run", async () => {
    expect(code(await exclude(hr.client, musa, second.start))).toBe("MLNP3");
    expect((await exclude(hr.client, musa, second.start, { excluded: false })).error).toBeNull();
    const made = await runMutation(ctxOf(hr, "hr"), createOffCycleRunSpec, {
      periodStart: second.start,
      reason: "missed_worker",
      workerIds: [musa],
      payDate: current.end,
      note: "Left out by mistake",
    } as never);
    const { data } = await admin
      .from("payslips")
      .select("worker_id, gross_kobo::text")
      .eq("run_id", made.runId);
    expect(data).toEqual([{ worker_id: musa, gross_kobo: "12000000" }]);
    expect(await paidOn(secondRun)).toEqual([ada]);
    // Held by that run now, so nobody can leave them out of it.
    expect(code(await exclude(hr.client, musa, current.start))).toBe("MLNP6");
  });

  it("another company is untouched", async () => {
    const { workerId } = await addPayrollWorker(admin, other.orgId);
    const doc = await inputs(other.client, first.start, other.orgId);
    expect(doc.workers.map((w) => w.worker_id)).toEqual([workerId]);
    expect("excluded" in doc).toBe(false);
  });
});

describe("days worked while paid elsewhere", () => {
  let co: TenantUser;
  let coHr: TestUser;
  let coFinance: TestUser;
  let phone: TestUser;
  let monthly = "";
  let daily = "";

  async function approvedDay(workerId: string, date: string) {
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
         values ($1, $2, private.timesheet_period_start($3::date, 20),
                 private.timesheet_period_end(private.timesheet_period_start($3::date, 20)))
         on conflict (organisation_id, worker_id, period_start) do nothing`,
        [co.orgId, workerId, date],
      );
      await db.query(
        `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id,
           work_date, no_shift_punch_id, scheduled_minutes, worked_minutes, ot_minutes, status,
           exceptions)
         select gen_random_uuid(), $1, t.id, $2, $3::date, gen_random_uuid(), 0, 480, 0,
                'approved', '{}'
         from public.timesheets t
         where t.organisation_id = $1 and t.worker_id = $2
           and t.period_start = private.timesheet_period_start($3::date, 20)`,
        [co.orgId, workerId, date],
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
  }

  async function finish(runId: string) {
    const { data } = await admin.from("payroll_anomalies").select("id").eq("run_id", runId);
    await coHr.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: co.orgId,
      p_run_id: runId,
      p_anomaly_ids: data!.map((a) => a.id),
    });
    await runMutation(ctxOf(coHr, "hr", co.orgId), submitRunSpec, { runId });
    await runMutation(ctxOf(coFinance, "finance", co.orgId), approveRunSpec, { runId });
  }

  beforeAll(async () => {
    co = await createTenantUser("px-days", "Exclusion Days Co");
    coHr = await createTestUser("px-days-hr");
    coFinance = await createTestUser("px-days-fin");
    phone = await createTestUser("px-days-worker");
    monthly = (await addPayrollWorker(admin, co.orgId, { first_name: "Bisi" })).workerId;
    const made = await admin
      .from("workers")
      .insert({
        organisation_id: co.orgId,
        staff_id: "PX-DAILY",
        first_name: "Chidi",
        last_name: "Okoro",
        employment_type: "permanent",
        start_date: "2025-01-06",
        tax_state: "Lagos",
      })
      .select("id")
      .single();
    expect(made.error).toBeNull();
    daily = made.data!.id;
    const rate = await admin.from("pay_rates").insert({
      organisation_id: co.orgId,
      worker_id: daily,
      pay_type: "daily",
      daily_rate_kobo: 1_000_000,
      effective_from: "2025-01-06",
    } as never);
    expect(rate.error).toBeNull();
    for (const id of [monthly, daily]) await giveBankDetails(admin, co.orgId, id);
    for (const [user, role, workerId] of [
      [coHr, "hr", null],
      [coFinance, "finance", null],
      [phone, "worker", daily],
    ] as const) {
      const member = await insertMembership(admin, {
        organisation_id: co.orgId,
        user_id: user.id,
        role,
        worker_id: workerId,
      });
      expect(member.error).toBeNull();
    }
    const set = (from: string, excluded: boolean) =>
      exclude(coHr.client, daily, from, { orgId: co.orgId, excluded });
    expect((await set(first.start, true)).error).toBeNull();
    expect((await set(second.start, false)).error).toBeNull();
    await approvedDay(daily, first.start);
    await approvedDay(daily, second.start);
  });

  it("warns by name in the cycle, and never pays those days later", async () => {
    const one = await runMutation(ctxOf(coHr, "hr", co.orgId), createRunSpec, {
      periodStart: first.start,
    });
    expect(await paidOn(one.runId)).toEqual([monthly]);
    const { data: warned } = await admin
      .from("payroll_anomalies")
      .select("worker_id, severity, detail")
      .eq("run_id", one.runId)
      .eq("code", "not_paid_here_has_days");
    expect(warned).toEqual([
      {
        worker_id: daily,
        severity: "warning",
        detail: { approved_days: 1, leave_days: 0, earlier_days: 0 },
      },
    ]);
    const left = await loadLeftOut(coHr.client, co.orgId, first.start, one.runId);
    expect(left).toMatchObject([{ workerId: daily, approvedDays: 1 }]);
    await finish(one.runId);

    // Paid here again from the next cycle: that cycle's own day is paid, the earlier one isn't
    // arrears.
    const two = await runMutation(ctxOf(coHr, "hr", co.orgId), createRunSpec, {
      periodStart: second.start,
    });
    const { data: slip } = await admin
      .from("payslips")
      .select("id, gross_kobo::text")
      .eq("run_id", two.runId)
      .eq("worker_id", daily)
      .single();
    expect((slip as unknown as { gross_kobo: string }).gross_kobo).toBe("1000000");
    const { data: lines } = await admin
      .from("payslip_lines")
      .select("code")
      .eq("payslip_id", slip!.id);
    expect(lines!.map((l) => l.code)).not.toContain("arrears");
  });

  it("the worker's own estimate says they're paid outside the app, without the reason", async () => {
    // The cycle before is still waiting for its run, so its estimate shows first.
    const before = await phone.client.rpc("my_pay_estimate_inputs", {
      p_organisation_id: co.orgId,
    });
    expect(before.data).toMatchObject({ state: "open" });
    // Paid elsewhere from that cycle on, there is nothing to work out in either.
    expect((await exclude(coHr.client, daily, second.start, { orgId: co.orgId })).error).toBeNull();
    const { data, error } = await phone.client.rpc("my_pay_estimate_inputs", {
      p_organisation_id: co.orgId,
    });
    expect(error).toBeNull();
    expect(data).toMatchObject({ state: "not_paid_here" });
    expect(JSON.stringify(data)).not.toMatch(/head office|reason/);
    const own = await phone.client.from("worker_pay_exclusions").select("id");
    expect(own.data ?? []).toEqual([]);
  });
});
