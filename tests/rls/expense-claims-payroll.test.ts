/**
 * Slice 3.2: an approved claim paid with salary, through the real database and the server engine.
 * - Paid as its own "Expenses repaid" line, in net pay only; gross, PAYE, pension, NHF, NSITF and ITF
 *   are what they are without it.
 * - Once: kept out of other runs, freed by a discarded draft and by a reversed run, held while the
 *   person is left off payroll; a claim approved after a run is submitted waits for the next.
 * - A cancelled claim can't go through on a draft that holds it; once submitted it can't be cancelled.
 * - A leaver's final-pay run repays it; the released payslip reads "paid".
 */
import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import {
  approveRunSpec,
  createOffCycleRunSpec,
  createRunSpec,
  recalculateRunSpec,
  submitRunSpec,
} from "@/server/payroll/runs";
import type { Database } from "@/types/db";

import { releaseThroughBankFile } from "./helpers/payout";
import { giveRuleSetV1 } from "./helpers/rule-sets";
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

const OCT = "2026-09-20";
const NOV = "2026-10-20";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let hr: TestUser;
let finance: TestUser;
let finance2: TestUser;
let ada: { workerId: string; userId: string };

const ctxOf = (user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: owner.orgId,
  role,
});

async function addWorker(first: string, extra: Record<string, unknown> = {}) {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `XP-${randomUUID().slice(0, 6)}`,
      first_name: first,
      last_name: "Payee",
      employment_type: "permanent",
      start_date: "2025-01-06",
      tax_state: "Lagos",
      ...extra,
    } as never)
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  const rate = await admin.from("pay_rates").insert({
    organisation_id: owner.orgId,
    worker_id: data.id,
    pay_type: "monthly",
    basic_kobo: 6_000_000,
    housing_kobo: 3_600_000,
    transport_kobo: 2_400_000,
    other_allowances_kobo: 0,
    effective_from: "2025-01-06",
  });
  if (rate.error) throw new Error(rate.error.message);
  const email = `rls-xp-${randomUUID()}@example.test`;
  const created = await admin.auth.admin.createUser({
    email,
    password: `${randomUUID()}a1`,
    email_confirm: true,
  });
  expect(created.error).toBeNull();
  const membership = await admin.from("memberships").insert({
    organisation_id: owner.orgId,
    user_id: created.data.user!.id,
    role: "worker",
    worker_id: data.id,
  });
  expect(membership.error).toBeNull();
  return { workerId: data.id, userId: created.data.user!.id };
}

/** Sends a claim as the server does, and approves it as the owner. */
async function approved(who: { userId: string }, amountKobo: number): Promise<string> {
  const receipt = randomUUID();
  await db.query(
    `insert into storage.objects (bucket_id, name, metadata)
     values ('expense-receipts', $1, '{"size": 100, "mimetype": "image/jpeg"}'::jsonb)`,
    [`${owner.orgId}/${receipt}.jpg`],
  );
  const sent = await admin.rpc("submit_expense_claim", {
    p_actor: who.userId,
    p_organisation_id: owner.orgId,
    p_category: "transport",
    p_amount_kobo: String(amountKobo),
    p_spent_on: "2026-10-01",
    p_note: "Bus to a client",
    p_receipt_id: receipt,
    p_mime_type: "image/jpeg",
    p_size_bytes: 100,
    p_sha256: randomBytes(32).toString("hex"),
  });
  expect(sent.error).toBeNull();
  const id = (sent.data as { id: string }).id;
  const done = await owner.client.rpc("decide_expense_claim", {
    p_organisation_id: owner.orgId,
    p_claim_id: id,
    p_step: "manager",
    p_approve: true,
    p_business: true,
  });
  expect(done.error).toBeNull();
  return id;
}

const slipOf = async (runId: string, workerId: string) => {
  const { data } = await admin
    .from("payslips")
    .select("*")
    .eq("run_id", runId)
    .eq("worker_id", workerId)
    .maybeSingle();
  return data;
};

const claimsOn = async (runId: string) => {
  const { data } = await admin
    .from("payslip_sources")
    .select("source_id, stands")
    .eq("run_id", runId)
    .eq("source_kind", "expense_claim")
    .order("source_id");
  return data!.filter((s) => s.stands).map((s) => s.source_id);
};

const payOf = async (claimId: string) => {
  const { data, error } = await owner.client.rpc("expense_claims_list", {
    p_organisation_id: owner.orgId,
    p_claim_id: claimId,
  });
  expect(error).toBeNull();
  return (data as { rows: { pay: { state: string } | null }[] }).rows[0]!.pay?.state ?? null;
};

const cancel = (claimId: string) =>
  owner.client.rpc("cancel_expense_claim", {
    p_organisation_id: owner.orgId,
    p_claim_id: claimId,
    p_reason: "Paid from petty cash",
  });

const create = async (periodStart: string) =>
  (await runMutation(ctxOf(hr, "hr"), createRunSpec, { periodStart })).runId;
const recalc = (runId: string) => runMutation(ctxOf(hr, "hr"), recalculateRunSpec, { runId });

/** Acknowledges the warnings and submits, as the preparer. */
async function submit(runId: string) {
  const { data } = await admin
    .from("payroll_anomalies")
    .select("id")
    .eq("run_id", runId)
    .eq("severity", "warning");
  if (data!.length > 0) {
    const ack = await hr.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: owner.orgId,
      p_run_id: runId,
      p_anomaly_ids: data!.map((a) => a.id),
    });
    expect(ack.error).toBeNull();
  }
  return runMutation(ctxOf(hr, "hr"), submitRunSpec, { runId });
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("xp-owner", "Expense Payroll Org");
  hr = await createTestUser("xp-hr", "Halima Bello");
  finance = await createTestUser("xp-finance", "Femi Finance");
  finance2 = await createTestUser("xp-finance2", "Funmi Finance");
  for (const [user, role] of [
    [hr, "hr"],
    [finance, "finance"],
    [finance2, "finance"],
  ] as const) {
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(error).toBeNull();
  }
  await db.query(
    "update public.memberships set payroll_approver_confirmed_at = now() where organisation_id = $1 and role = 'finance'",
    [owner.orgId],
  );
  await giveRuleSetV1(admin, owner.orgId);
  const on = await owner.client.rpc("set_expense_settings", {
    p_organisation_id: owner.orgId,
    p_enabled: true,
    p_finance_limit_kobo: 100_000_000,
  });
  expect(on.error).toBeNull();
  ada = await addWorker("Ada");
});

afterAll(async () => {
  await db?.end();
});

describe("paying claims with salary", () => {
  let octRun: string;
  let paid: string;

  it("is its own line, in net pay only", async () => {
    // The same month without a claim, to compare against.
    octRun = await create(OCT);
    const without = (await slipOf(octRun, ada.workerId))!;
    paid = await approved(ada, 450_000);
    await recalc(octRun);
    const slip = (await slipOf(octRun, ada.workerId))!;
    expect(slip.expenses_kobo).toBe(450_000);
    expect(slip.net_kobo).toBe(without.net_kobo + 450_000);
    for (const key of [
      "gross_kobo",
      "paye_kobo",
      "pension_employee_kobo",
      "pension_employer_kobo",
      "nhf_kobo",
      "other_deductions_kobo",
      "nsitf_kobo",
      "itf_kobo",
      "employer_cost_kobo",
    ] as const) {
      expect([key, slip[key]]).toEqual([key, without[key]]);
    }
    const { data: lines } = await admin
      .from("payslip_lines")
      .select("kind, code, amount_kobo, taxable, pensionable, label")
      .eq("payslip_id", slip.id)
      .eq("code", "expense_repaid");
    expect(lines).toEqual([
      {
        kind: "reimbursement",
        code: "expense_repaid",
        amount_kobo: 450_000,
        taxable: false,
        pensionable: false,
        label: "Expenses repaid: Transport, 1 Oct 2026",
      },
    ]);
    expect(await claimsOn(octRun)).toEqual([paid]);
    // A draft doesn't tell the person anything yet.
    expect(await payOf(paid)).toBeNull();
  });

  it("a cancelled claim can't go through on a draft that holds it", async () => {
    const other = await approved(ada, 100_000);
    await recalc(octRun);
    expect(await claimsOn(octRun)).toEqual([paid, other].sort());
    expect((await cancel(other)).error).toBeNull();
    await expect(submit(octRun)).rejects.toThrow();
    await recalc(octRun);
    expect(await claimsOn(octRun)).toEqual([paid]);
  });

  it("another period's draft doesn't take a claim this one holds; discarding frees it", async () => {
    const novRun = await create(NOV);
    expect(await claimsOn(novRun)).toEqual([]);
    const discarded = await hr.client.rpc("discard_regular_run", {
      p_organisation_id: owner.orgId,
      p_run_id: novRun,
      p_reason: "Prepared too early",
    });
    expect(discarded.error).toBeNull();
    expect(await claimsOn(novRun)).toEqual([]);
  });

  it("submitted: can't be cancelled, and a claim approved since waits for the next run", async () => {
    await submit(octRun);
    expect(await payOf(paid)).toBe("in_run");
    expect((await cancel(paid)).error?.code).toBe("MLEXC");
    const later = await approved(ada, 200_000);
    // The approver's own reading still matches what was submitted.
    await runMutation(ctxOf(finance, "finance"), approveRunSpec, { runId: octRun });
    expect(await claimsOn(octRun)).toEqual([paid]);
    expect(await payOf(later)).toBeNull();
  });

  it("a reversed run frees its claim, and the reversal adds up", async () => {
    const reversed = await finance.client.rpc("reverse_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: octRun,
      p_reason: "Wrong cycle",
    });
    expect(reversed.error).toBeNull();
    const done = await finance2.client.rpc("approve_payroll_reversal", {
      p_organisation_id: owner.orgId,
      p_run_id: reversed.data!,
    });
    expect(done.error).toBeNull();
    expect(await claimsOn(octRun)).toEqual([]);
    expect((await slipOf(reversed.data!, ada.workerId))!.expenses_kobo).toBe(450_000);
    expect(await payOf(paid)).toBeNull();
  });

  it("is held while the person is left off payroll, then paid and shown as paid", async () => {
    const run = await create(OCT);
    const left = await hr.client.rpc("set_worker_pay_exclusion", {
      p_organisation_id: owner.orgId,
      p_worker_id: ada.workerId,
      p_excluded: true,
      p_effective_from: OCT,
      p_reason: "Paid elsewhere",
    });
    expect(left.error).toBeNull();
    await recalc(run);
    expect(await claimsOn(run)).toEqual([]);
    const back = await hr.client.rpc("set_worker_pay_exclusion", {
      p_organisation_id: owner.orgId,
      p_worker_id: ada.workerId,
      p_excluded: false,
      p_effective_from: OCT,
      p_reason: "Back on payroll",
    });
    expect(back.error).toBeNull();
    await recalc(run);
    // Both approved claims are waiting, each once.
    expect(await claimsOn(run)).toHaveLength(2);
    await submit(run);
    await runMutation(ctxOf(finance, "finance"), approveRunSpec, { runId: run });
    await releaseThroughBankFile(admin, owner, run, finance2);
    expect(await payOf(paid)).toBe("paid");
    const waiting = await admin
      .from("payslip_sources")
      .select("source_id")
      .eq("source_kind", "expense_claim")
      .eq("stands", true)
      .eq("source_id", paid);
    expect(waiting.data).toHaveLength(1);
  });

  it("keeps the run's own total of expenses, strictly", async () => {
    const { rows } = await db.query<{ ok: boolean; expenses: string }>(
      `select r.expenses_kobo::text as expenses,
         r.expenses_kobo = (select sum(p.expenses_kobo) from public.payslips p where p.run_id = r.id) as ok
       from public.payroll_runs r
       where r.organisation_id = $1 and r.kind = 'regular' and r.status = 'released'`,
      [owner.orgId],
    );
    expect(rows).toEqual([{ expenses: "650000", ok: true }]);
  });

  let bola: { workerId: string; userId: string };
  let novRun: string;

  it("a final-pay run takes a leaver's claim back from a regular draft", async () => {
    bola = await addWorker("Bola", { end_date: "2026-11-05" });
    const claim = await approved(bola, 90_000);
    novRun = await create(NOV);
    expect(await claimsOn(novRun)).toEqual([claim]);
    const made = await runMutation(ctxOf(hr, "hr"), createOffCycleRunSpec, {
      periodStart: NOV,
      payDate: "2026-11-10",
      reason: "final_pay",
      note: "Leaving",
      workerIds: [bola.workerId],
    });
    // The draft lets the claim go at once and is marked to be worked out again.
    expect(await claimsOn(novRun)).toEqual([]);
    const { data } = await admin
      .from("payroll_runs")
      .select("needs_recalculation")
      .eq("id", novRun)
      .single();
    expect(data!.needs_recalculation).toBe(true);
    // As for their pay: the regular draft is worked out first (leaving them out), then this one.
    await recalc(novRun);
    await recalc(made.runId);
    expect(await claimsOn(made.runId)).toEqual([claim]);
    expect((await slipOf(made.runId, bola.workerId))!.expenses_kobo).toBe(90_000);
    expect(await claimsOn(novRun)).toEqual([]);
    await submit(made.runId);
    await runMutation(ctxOf(finance, "finance"), approveRunSpec, { runId: made.runId });
    await releaseThroughBankFile(admin, owner, made.runId, finance2);
    expect(await payOf(claim)).toBe("paid");
  });

  it("a claim approved after final pay goes on the next monthly run", async () => {
    const claim = await approved(bola, 30_000);
    // November's monthly run is posted first, so December's isn't blocked by it.
    await recalc(novRun);
    await submit(novRun);
    await runMutation(ctxOf(finance, "finance"), approveRunSpec, { runId: novRun });
    const next = await create("2026-11-20");
    expect(await claimsOn(next)).toEqual([claim]);
    expect(await slipOf(next, bola.workerId)).toMatchObject({
      gross_kobo: 0,
      paye_kobo: 0,
      expenses_kobo: 30_000,
      net_kobo: 30_000,
    });
    // Approved since submission: the approver's reading of the inputs still matches.
    await submit(next);
    await approved(bola, 10_000);
    await runMutation(ctxOf(finance, "finance"), approveRunSpec, { runId: next });
    expect(await claimsOn(next)).toEqual([claim]);
  });

  it("a missed-worker run repays too", async () => {
    const chi = await addWorker("Chi");
    const claim = await approved(chi, 40_000);
    const made = await runMutation(ctxOf(hr, "hr"), createOffCycleRunSpec, {
      periodStart: OCT,
      payDate: "2026-11-10",
      reason: "missed_worker",
      note: "Left off",
      workerIds: [chi.workerId],
    });
    expect(await claimsOn(made.runId)).toEqual([claim]);
    expect((await slipOf(made.runId, chi.workerId))!.expenses_kobo).toBe(40_000);
  });

  it("undoing paid outside payroll puts the claim back for the next run", async () => {
    const efe = await addWorker("Efe");
    const claim = await approved(efe, 12_000);
    const call = (
      client: Client,
      fn: "mark_expense_paid_outside" | "unmark_expense_paid_outside",
    ) =>
      client.rpc(fn, { p_organisation_id: owner.orgId, p_claim_id: claim, p_reason: "By mistake" });
    // Nothing to undo yet; HR may not undo.
    expect((await call(finance.client, "unmark_expense_paid_outside")).error?.code).toBe("MLEX6");
    expect((await call(finance.client, "mark_expense_paid_outside")).error).toBeNull();
    expect((await call(hr.client, "unmark_expense_paid_outside")).error?.code).toBe("42501");
    expect((await call(finance.client, "unmark_expense_paid_outside")).error).toBeNull();
    expect((await call(finance.client, "unmark_expense_paid_outside")).error?.code).toBe("MLEX6");
    // Marked and undone again: the latest line decides.
    expect((await call(finance.client, "mark_expense_paid_outside")).error).toBeNull();
    expect((await call(finance.client, "unmark_expense_paid_outside")).error).toBeNull();
    const made = await runMutation(ctxOf(hr, "hr"), createOffCycleRunSpec, {
      periodStart: OCT,
      payDate: "2026-11-11",
      reason: "missed_worker",
      note: "After undo",
      workerIds: [efe.workerId],
    });
    expect(await claimsOn(made.runId)).toEqual([claim]);
    // Once that run is in review, it can't be marked as paid another way.
    await submit(made.runId);
    expect((await call(finance.client, "mark_expense_paid_outside")).error?.code).toBe("MLEXC");
  });

  it("paid outside payroll: off every run, its cost kept and never named", async () => {
    const dayo = await addWorker("Dayo");
    const claim = await approved(dayo, 55_000);
    const run = await create("2026-12-20").catch(() => null);
    const mark = (client: Client) =>
      client.rpc("mark_expense_paid_outside", {
        p_organisation_id: owner.orgId,
        p_claim_id: claim,
        p_reason: "Paid in cash",
      });
    expect((await mark(hr.client)).error?.code).toBe("42501");
    const count = async () =>
      (
        await hr.client.rpc("expense_claims_not_on_run", {
          p_organisation_id: owner.orgId,
          p_run_id: novRun,
        })
      ).data!;
    const before = await count();
    expect((await mark(finance.client)).error).toBeNull();
    expect((await mark(finance.client)).error?.code).toBe("MLEX6");
    expect((await cancel(claim)).error?.code).toBe("MLEX6");
    if (run) {
      await recalc(run);
      expect(await claimsOn(run)).not.toContain(claim);
    }
    expect(await count()).toBeLessThanOrEqual(before);

    const { rows } = await db.query<{ id: string; description: string }>(
      `select e.id, e.description from public.cost_entries e
       join public.expense_claim_decisions d on d.cost_entry_id = e.id where d.claim_id = $1`,
      [claim],
    );
    expect(rows.map((r) => r.description)).toEqual(["Expense claim, transport"]);
    const reversed = await owner.client.rpc("reverse_cost_entry", {
      p_organisation_id: owner.orgId,
      p_entry_id: rows[0]!.id,
      p_reason: "From the costs page",
    });
    expect(reversed.error?.code).toBe("MLEXF");

    // What a client's invoice would print for it, rebilled: neither the person nor their words.
    const moved = await owner.client.rpc("set_expense_claim_costing", {
      p_organisation_id: owner.orgId,
      p_claim_id: claim,
      p_tag_kind: "client",
      p_tag_id: (
        await admin
          .from("clients")
          .insert({ organisation_id: owner.orgId, name: "Greenfield Foods" })
          .select("id")
          .single()
      ).data!.id,
      p_rebillable: true,
    });
    expect(moved.error).toBeNull();
    const items = await db.query<{ description: string }>(
      "select description from private.rebillable_cost_items($1, null, null, current_date)",
      [owner.orgId],
    );
    expect(items.rows.map((r) => r.description)).toEqual(["Expense claim, transport"]);
    expect(JSON.stringify(items.rows)).not.toMatch(/Dayo|Payee|Bus to a client/);
  });

  it("warns those who read payroll that salary may never pay a claim", async () => {
    const eze = await addWorker("Eze", { end_date: "2026-11-05" });
    const claim = await approved(eze, 20_000);
    const { data } = await finance.client.rpc("expense_claims_list", {
      p_organisation_id: owner.orgId,
      p_claim_id: claim,
    });
    expect((data as { rows: { payroll_warning: string }[] }).rows[0]!.payroll_warning).toBe(
      "ended",
    );
  });

  it("sweeps only receipt photos with no claim", async () => {
    const stray = `${owner.orgId}/${randomUUID()}.jpg`;
    await db.query(
      `insert into storage.objects (bucket_id, name, created_at) values ('expense-receipts', $1, now() - interval '2 days')`,
      [stray],
    );
    await db.query(
      "update storage.objects set created_at = now() - interval '2 days' where bucket_id = 'expense-receipts' and name like $1",
      [`${owner.orgId}/%`],
    );
    const swept = await admin.rpc("orphan_expense_receipt_objects", {});
    expect(swept.data).toContain(stray);
    const { rows } = await db.query<{ storage_path: string }>(
      "select storage_path from public.expense_receipts where organisation_id = $1",
      [owner.orgId],
    );
    for (const r of rows) expect(swept.data).not.toContain(r.storage_path);
    expect((await hr.client.rpc("orphan_expense_receipt_objects", {})).error).not.toBeNull();
  });
});
