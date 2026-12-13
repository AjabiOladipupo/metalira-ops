/**
 * Slice PR.1: payroll run tidy-ups (docs/PHASE_5.md "PR.1") against the real database.
 * - A regular draft is discarded with a reason by the payroll preparers only (owner, HR; Finance,
 *   admin and another company refused), never an off-cycle run (MLRG1), never twice (MLRG2), only
 *   a draft (MLRG3), never one that was ever submitted (MLRG4), never while another action holds
 *   the run's row lock (MLRG5); its payslips, anomalies and adjustments go, the row stays with
 *   zero totals and never changes again (MLOC7), and the audit row keeps what went.
 * - Standing records stay: a loan series' posted instalment is untouched and the period's new run
 *   brings its next instalment back; a one-off added on the discarded draft doesn't come back.
 * - The period is free again: a new regular run for it is prepared.
 * - Acknowledging in a batch with one note: never a blocking anomaly (MLPRB), never another
 *   company's run, 500 a call, the note on the audit row, each anomaly with its acknowledger.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Database } from "@/types/db";

import {
  addPayrollWorker,
  OCT_START,
  resultsFor,
  saveResults,
  seedPayrollRun,
  SHA,
} from "./helpers/payroll";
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

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";

let admin: Client;
let db: pg.Client;

async function addMember(user: TestUser, role: Role, orgId: string) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

const discard = (client: Client, orgId: string, runId: string, reason = "Prepared too early") =>
  client.rpc("discard_regular_run", {
    p_organisation_id: orgId,
    p_run_id: runId,
    p_reason: reason,
  });

const countOn = async (
  table:
    "payslips" | "payslip_sources" | "payslip_lines" | "payroll_adjustments" | "payroll_anomalies",
  runId: string,
) =>
  (await admin.from(table).select("id", { count: "exact", head: true }).eq("run_id", runId)).count;

async function approveAsFinance(orgId: string, runId: string, finance: TestUser) {
  const clock = await admin.rpc("payroll_clock");
  expect(clock.error).toBeNull();
  const checked = await admin.rpc("record_payroll_approval_check", {
    p_organisation_id: orgId,
    p_run_id: runId,
    p_actor: finance.id,
    p_inputs_sha256: SHA,
    p_read_started_at: clock.data!,
  });
  expect(checked.error).toBeNull();
  const approved = await finance.client.rpc("approve_payroll_run", {
    p_organisation_id: orgId,
    p_run_id: runId,
  });
  expect(approved.error).toBeNull();
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

describe("discarding a regular draft", () => {
  it("is for the preparers only, removes the draft's rows, and frees the period", async () => {
    const owner = await createTenantUser("ppr1-owner", "Payroll Tidy Org");
    const other = await createTenantUser("ppr1-other", "Payroll Tidy Other Org");
    const hr = await createTestUser("ppr1-hr");
    const finance = await createTestUser("ppr1-fin");
    const adminUser = await createTestUser("ppr1-admin");
    await addMember(hr, "hr", owner.orgId);
    await addMember(finance, "finance", owner.orgId);
    await addMember(adminUser, "admin", owner.orgId);
    const run = await seedPayrollRun(admin, owner);
    expect(await countOn("payslips", run.runId)).toBe(1);
    expect(await countOn("payroll_anomalies", run.runId)).toBe(1);

    expect((await discard(finance.client, owner.orgId, run.runId)).error?.code).toBe(DENIED);
    expect((await discard(adminUser.client, owner.orgId, run.runId)).error?.code).toBe(DENIED);
    expect((await discard(other.client, owner.orgId, run.runId)).error?.code).toBe(DENIED);
    expect((await discard(other.client, other.orgId, run.runId)).error?.code).toBe("P0002");
    expect((await discard(hr.client, owner.orgId, run.runId, "")).error?.code).toBe("22023");
    expect(
      (await discard(hr.client, owner.orgId, run.runId, "Staff 12345678901 asked")).error?.code,
    ).toBe("22023");

    // An off-cycle draft has its own Discard.
    const offCycle = await owner.client.rpc("create_off_cycle_run", {
      p_organisation_id: owner.orgId,
      p_period_start: OCT_START,
      p_pay_date: "2026-10-16",
      p_reason: "one_off",
      p_note: "Long-service award",
      p_worker_ids: [run.workerId],
    });
    expect(offCycle.error).toBeNull();
    expect((await discard(owner.client, owner.orgId, offCycle.data!)).error?.code).toBe("MLRG1");

    // Another action holding the run's row lock: refused at once, never waited for.
    await db.query("begin");
    try {
      await db.query("select id from public.payroll_runs where id = $1 for update", [run.runId]);
      expect((await discard(hr.client, owner.orgId, run.runId)).error?.code).toBe("MLRG5");
    } finally {
      await db.query("rollback");
    }

    const done = await discard(hr.client, owner.orgId, run.runId);
    expect(done.error).toBeNull();
    expect(done.data).toEqual({ payslips: 1, anomalies: 1, adjustments: 1 });

    const { data: row } = await admin
      .from("payroll_runs")
      .select("status, kind, discarded_by, discard_reason, worker_count, net_kobo, gross_kobo")
      .eq("id", run.runId)
      .single();
    expect(row).toEqual({
      status: "draft",
      kind: "regular",
      discarded_by: hr.id,
      discard_reason: "Prepared too early",
      worker_count: 0,
      net_kobo: 0,
      gross_kobo: 0,
    });
    for (const table of [
      "payslips",
      "payslip_sources",
      "payslip_lines",
      "payroll_adjustments",
      "payroll_anomalies",
    ] as const) {
      expect(await countOn(table, run.runId), table).toBe(0);
    }
    const { data: audit } = await admin
      .from("audit_log")
      .select("actor_id, before, reason")
      .eq("entity_id", run.runId)
      .eq("action", "payroll.run_discarded")
      .single();
    expect(audit?.actor_id).toBe(hr.id);
    expect(audit?.reason).toBe("Prepared too early");
    const before = audit?.before as { deleted_adjustments: { id: string; amount_kobo: string }[] };
    expect(before.deleted_adjustments).toEqual([
      expect.objectContaining({ id: run.adjustmentId, amount_kobo: "1500000" }),
    ]);

    // Never changes again.
    expect((await discard(hr.client, owner.orgId, run.runId)).error?.code).toBe("MLRG2");
    expect(
      (
        await saveResults(
          admin,
          owner,
          run.runId,
          resultsFor({ workerId: run.workerId, payRateId: run.payRateId, adjustmentId: null }),
        )
      ).error?.code,
    ).toBe("MLOC7");
    const adj = await owner.client.rpc("add_payroll_adjustment", {
      p_organisation_id: owner.orgId,
      p_run_id: run.runId,
      p_worker_id: run.workerId,
      p_kind: "earning",
      p_label: "Bonus",
      p_amount_kobo: "100000",
      p_pensionable: false,
      p_taxable: true,
      p_instalments: 1,
      p_reason: "Again",
    });
    expect(adj.error?.code).toBe("MLOC7");
    const submitted = await owner.client.rpc("submit_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: run.runId,
    });
    expect(submitted.error?.code).toMatch(/^(MLOC7|MLPRD)$/);
    await expect(
      db.query("update public.payroll_runs set discard_reason = 'x' where id = $1", [run.runId]),
    ).rejects.toMatchObject({ code: "MLOC7" });
    await expect(
      db.query("delete from public.payroll_runs where id = $1", [run.runId]),
    ).rejects.toMatchObject({ code: "MLPRD" });

    // The period is free again: a new regular run is prepared for it.
    const again = await owner.client.rpc("create_payroll_run", {
      p_organisation_id: owner.orgId,
      p_period_start: OCT_START,
    });
    expect(again.error).toBeNull();
    expect(again.data).not.toBe(run.runId);
    // ...and only one live regular run per period.
    const twice = await owner.client.rpc("create_payroll_run", {
      p_organisation_id: owner.orgId,
      p_period_start: OCT_START,
    });
    expect(twice.error?.code).toBe("MLPRA");
  });

  it("refuses a run in review and a draft that was ever submitted", async () => {
    const owner = await createTenantUser("ppr1-sub", "Payroll Tidy Submitted Org");
    const finance = await createTestUser("ppr1-sub-fin");
    await addMember(finance, "finance", owner.orgId);
    const run = await seedPayrollRun(admin, owner, { submit: true });
    expect((await discard(owner.client, owner.orgId, run.runId)).error?.code).toBe("MLRG3");
    const back = await finance.client.rpc("return_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: run.runId,
      p_reason: "Night overtime isn't approved yet",
    });
    expect(back.error).toBeNull();
    expect((await discard(owner.client, owner.orgId, run.runId)).error?.code).toBe("MLRG4");
    // Even the database owner can't mark it discarded around the function.
    await expect(
      db.query(
        `update public.payroll_runs set discarded_at = now(), discarded_by = $2,
           discard_reason = 'x', needs_recalculation = true, worker_count = 0, gross_kobo = 0,
           paye_kobo = 0, pension_employee_kobo = 0, pension_employer_kobo = 0, nhf_kobo = 0,
           other_deductions_kobo = 0, net_kobo = 0, nsitf_kobo = 0, itf_kobo = 0,
           employer_cost_kobo = 0, carried_forward_kobo = 0
         where id = $1`,
        [run.runId, owner.id],
      ),
    ).rejects.toMatchObject({ code: "MLRG4" });
    expect(await countOn("payslips", run.runId)).toBe(1);
  });

  it("removes the draft's adjustments and keeps standing records for the next run", async () => {
    const owner = await createTenantUser("ppr1-loan", "Payroll Tidy Loan Org");
    const finance = await createTestUser("ppr1-loan-fin");
    await addMember(finance, "finance", owner.orgId);
    const { workerId, payRateId } = await addPayrollWorker(admin, owner.orgId);
    const SEP = { start: "2026-08-20", end: "2026-09-19" };

    // September: a ₦30,000 loan repaid in 3 × ₦10,000, posted.
    const sep = await owner.client.rpc("create_payroll_run", {
      p_organisation_id: owner.orgId,
      p_period_start: SEP.start,
    });
    expect(sep.error).toBeNull();
    const loan = await owner.client.rpc("add_payroll_adjustment", {
      p_organisation_id: owner.orgId,
      p_run_id: sep.data!,
      p_worker_id: workerId,
      p_kind: "deduction",
      p_label: "Loan repayment",
      p_amount_kobo: "1000000",
      p_pensionable: false,
      p_taxable: false,
      p_instalments: 3,
      p_reason: "₦30,000 loan of 1 Aug",
      p_deduction_basis: "loan_or_advance",
    });
    expect(loan.error).toBeNull();
    const doc = resultsFor(
      { workerId, payRateId, adjustmentId: null },
      { period: SEP, anomalies: [] },
    );
    const slip = (doc.payslips as Record<string, unknown>[])[0]!;
    (slip.lines as Record<string, unknown>[]).push({
      code: "deduction",
      kind: "deduction",
      label: "Loan repayment",
      amount_kobo: "1000000",
      pensionable: false,
      taxable: false,
      sources: [{ kind: "adjustment", id: loan.data!, from: SEP.start, to: SEP.end }],
    });
    slip.other_deductions_kobo = "1000000";
    slip.net_kobo = String(BigInt(slip.net_kobo as string) - 1_000_000n);
    const totals = doc.totals as Record<string, unknown>;
    totals.other_deductions_kobo = "1000000";
    totals.net_kobo = String(BigInt(totals.net_kobo as string) - 1_000_000n);
    expect((await saveResults(admin, owner, sep.data!, doc)).error).toBeNull();
    expect(
      (
        await owner.client.rpc("submit_payroll_run", {
          p_organisation_id: owner.orgId,
          p_run_id: sep.data!,
        })
      ).error,
    ).toBeNull();
    await approveAsFinance(owner.orgId, sep.data!, finance);
    const { data: series } = await admin
      .from("payroll_adjustments")
      .select("series_id")
      .eq("id", loan.data!)
      .single();
    const seriesId = series!.series_id;

    // October: instalment 2 comes across; HR adds a one-off bonus; then discards the draft.
    const oct = await owner.client.rpc("create_payroll_run", {
      p_organisation_id: owner.orgId,
      p_period_start: OCT_START,
    });
    expect(oct.error).toBeNull();
    const bonus = await owner.client.rpc("add_payroll_adjustment", {
      p_organisation_id: owner.orgId,
      p_run_id: oct.data!,
      p_worker_id: workerId,
      p_kind: "earning",
      p_label: "Christmas bonus",
      p_amount_kobo: "2500000",
      p_pensionable: false,
      p_taxable: true,
      p_instalments: 1,
      p_reason: "Agreed in November",
    });
    expect(bonus.error).toBeNull();
    const { data: onOct } = await admin
      .from("payroll_adjustments")
      .select("label, instalment_number")
      .eq("run_id", oct.data!)
      .order("label");
    expect(onOct).toEqual([
      { label: "Christmas bonus", instalment_number: 1 },
      { label: "Loan repayment", instalment_number: 2 },
    ]);
    const done = await discard(owner.client, owner.orgId, oct.data!, "Bonus agreed after all");
    expect(done.error).toBeNull();
    expect(done.data).toEqual({ payslips: 0, anomalies: 0, adjustments: 2 });
    expect(await countOn("payroll_adjustments", oct.data!)).toBe(0);

    // The standing series is untouched: September's posted instalment 1 stays.
    const { data: kept } = await admin
      .from("payroll_adjustments")
      .select("run_id, instalment_number, amount_kobo")
      .eq("series_id", seriesId);
    expect(kept).toEqual([{ run_id: sep.data!, instalment_number: 1, amount_kobo: 1_000_000 }]);

    // The period's new run brings the loan's instalment 2 back; the one-off bonus doesn't.
    const fresh = await owner.client.rpc("create_payroll_run", {
      p_organisation_id: owner.orgId,
      p_period_start: OCT_START,
    });
    expect(fresh.error).toBeNull();
    const { data: onFresh } = await admin
      .from("payroll_adjustments")
      .select("label, series_id, instalment_number, instalment_count, amount_kobo")
      .eq("run_id", fresh.data!);
    expect(onFresh).toEqual([
      {
        label: "Loan repayment",
        series_id: seriesId,
        instalment_number: 2,
        instalment_count: 3,
        amount_kobo: 1_000_000,
      },
    ]);
  });
});

describe("acknowledging anomalies in a batch", () => {
  let owner: TenantUser;
  let other: TenantUser;
  let hr: TestUser;
  let finance: TestUser;
  let runId: string;
  let warningId: string;
  let blockingId: string;
  let otherAnomaly: string;
  let otherRunId: string;

  beforeAll(async () => {
    owner = await createTenantUser("ppr1-ack", "Payroll Tidy Ack Org");
    other = await createTenantUser("ppr1-ack-other", "Payroll Tidy Ack Other Org");
    hr = await createTestUser("ppr1-ack-hr");
    finance = await createTestUser("ppr1-ack-fin");
    await addMember(hr, "hr", owner.orgId);
    await addMember(finance, "finance", owner.orgId);
    const seeded = await seedPayrollRun(admin, owner);
    runId = seeded.runId;
    const saved = await saveResults(
      admin,
      owner,
      runId,
      resultsFor(
        {
          workerId: seeded.workerId,
          payRateId: seeded.payRateId,
          adjustmentId: seeded.adjustmentId,
        },
        {
          anomalies: [
            {
              worker_id: seeded.workerId,
              code: "no_pension_details",
              severity: "warning",
              detail: { no_pfa: true, no_rsa_pin: true },
            },
            { code: "previous_not_posted", severity: "blocking", detail: {} },
          ],
        },
      ),
    );
    expect(saved.error).toBeNull();
    const { data: rows } = await admin
      .from("payroll_anomalies")
      .select("id, severity")
      .eq("run_id", runId);
    warningId = rows!.find((a) => a.severity === "warning")!.id;
    blockingId = rows!.find((a) => a.severity === "blocking")!.id;
    const theirs = await seedPayrollRun(admin, other);
    otherRunId = theirs.runId;
    const { data: theirRows } = await admin
      .from("payroll_anomalies")
      .select("id")
      .eq("run_id", otherRunId);
    otherAnomaly = theirRows![0]!.id;
  });

  const ack = (client: Client, orgId: string, run: string, ids: string[], note?: string) =>
    client.rpc("acknowledge_payroll_anomaly_batch", {
      p_organisation_id: orgId,
      p_run_id: run,
      p_anomaly_ids: ids,
      ...(note !== undefined ? { p_note: note } : {}),
    });

  it("refuses blocking anomalies, other companies' runs, other roles and bad input", async () => {
    expect((await ack(hr.client, owner.orgId, runId, [warningId, blockingId])).error?.code).toBe(
      "MLPRB",
    );
    expect((await ack(finance.client, owner.orgId, runId, [warningId])).error?.code).toBe(DENIED);
    expect((await ack(other.client, owner.orgId, runId, [warningId])).error?.code).toBe(DENIED);
    // Another company's run, or its anomaly on our run: not found.
    expect((await ack(hr.client, owner.orgId, otherRunId, [otherAnomaly])).error?.code).toBe(
      "P0002",
    );
    expect((await ack(hr.client, owner.orgId, runId, [otherAnomaly])).error?.code).toBe("P0002");
    expect((await ack(hr.client, owner.orgId, runId, [])).error?.code).toBe("22023");
    const many = Array.from({ length: 501 }, () => randomUUID());
    expect((await ack(hr.client, owner.orgId, runId, many)).error?.code).toBe("22023");
    expect(
      (await ack(hr.client, owner.orgId, runId, [warningId], "Call 08012345678 first")).error?.code,
    ).toBe("22023");
    expect(
      (await ack(hr.client, owner.orgId, runId, [warningId], "See https://example.test")).error
        ?.code,
    ).toBe("22023");
    // Nothing was acknowledged by any refused call.
    const { data: rows } = await admin
      .from("payroll_anomalies")
      .select("acknowledged_at")
      .eq("run_id", runId);
    expect(rows!.every((r) => r.acknowledged_at === null)).toBe(true);
  });

  it("acknowledges the warnings with one note, recording who and when", async () => {
    const done = await ack(hr.client, owner.orgId, runId, [warningId], "Checked with HR files");
    expect(done.error).toBeNull();
    expect(done.data).toBe(1);
    const { data: row } = await admin
      .from("payroll_anomalies")
      .select("acknowledged_by, acknowledged_at")
      .eq("id", warningId)
      .single();
    expect(row!.acknowledged_by).toBe(hr.id);
    expect(row!.acknowledged_at).not.toBeNull();
    const { data: audit } = await admin
      .from("audit_log")
      .select("actor_id, after, reason")
      .eq("entity_id", runId)
      .eq("action", "payroll.anomalies_acknowledged")
      .order("at", { ascending: false })
      .limit(1)
      .single();
    expect(audit?.actor_id).toBe(hr.id);
    expect(audit?.reason).toBe("Checked with HR files");
    expect(audit?.after).toMatchObject({ count: 1, batch: true, noted: true });
    // Already acknowledged: counted 0, no new audit row.
    const again = await ack(hr.client, owner.orgId, runId, [warningId]);
    expect(again.error).toBeNull();
    expect(again.data).toBe(0);
    // The blocking one is still open.
    const { data: blocking } = await admin
      .from("payroll_anomalies")
      .select("acknowledged_at")
      .eq("id", blockingId)
      .single();
    expect(blocking!.acknowledged_at).toBeNull();
  });

  it("refuses a discarded run", async () => {
    // Another company's run, named under one's own company: not found.
    const done = await discard(owner.client, owner.orgId, otherRunId);
    expect(done.error?.code).toBe("P0002");
    const theirs = await discard(other.client, other.orgId, otherRunId);
    expect(theirs.error).toBeNull();
    expect((await ack(other.client, other.orgId, otherRunId, [otherAnomaly])).error?.code).toBe(
      "MLRG2",
    );
  });
});
