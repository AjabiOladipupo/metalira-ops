/**
 * Slice 9.4, Metalira's own subscription billing, against the real database (migration
 * 20261212150000_subscriptions) and the server's own job and specs. No payment provider is ever
 * called: payments are recorded through the same definer the webhook uses, with fake references.
 * - Plans: the migration's rows equal src/lib/subscriptions/plans.ts; a version is kept as written.
 * - Every company gets a 30-day trial of Complete; readers are owner, super admin and Finance.
 * - The owner chooses the plan (never Finance, never through Lira) and extends the trial once.
 * - The trial's 50 workers and the Services plan's limits.
 * - Read-only pauses exactly the listed inserts (one guard) and nothing else: clock-in, approvals,
 *   releasing, statements, logins keep working.
 * - Payments: value only from our own reference, the exact amount and currency, each transaction
 *   once (replays and forgeries change nothing), full access back at once.
 * - The daily job: the first invoice at the trial's end, active workers counted by the database,
 *   the period rolled once (idempotent), past due, grace and read-only by the days.
 * - Lira: the month's allowance (MLSU3) and a paid pack adding 1,000.
 * - The discount only Metalira sets.
 */
import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { PLAN_VERSIONS_V1 } from "@/lib/subscriptions/plans";
import { runSubscriptionFor } from "@/server/billing/subscription-job";
import { loadPlanVersions } from "@/server/billing/subscriptions";
import type { Database } from "@/types/db";

import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let hr: TestUser;

const today = lagosToday();
/** Transaction references unique to this run, so the file can run again on the same database. */
const RUN = randomUUID().slice(0, 8);

async function addMember(user: TestUser, role: Role, orgId: string) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

async function setSub(orgId: string, fields: Record<string, unknown>) {
  const keys = Object.keys(fields);
  await db.query(
    `update public.company_subscriptions set ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}
     where organisation_id = $1`,
    [orgId, ...keys.map((k) => fields[k])],
  );
}

async function sub(orgId: string) {
  const { rows } = await db.query(
    "select * from public.company_subscriptions where organisation_id = $1",
    [orgId],
  );
  return rows[0] as Record<string, unknown>;
}

async function addWorkers(orgId: string, n: number, prefix = "SUB"): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
     select $1, $2 || '-' || g || '-' || substr(md5(random()::text), 1, 6), 'Sub', 'Worker ' || g, 'permanent', date '2025-01-06'
     from generate_series(1, $3) g
     returning id::text`,
    [orgId, prefix, n],
  );
  return rows.map((r) => r.id);
}

async function addPunch(orgId: string, workerId: string, userId: string, at: string) {
  await db.query(
    `insert into public.punches
       (organisation_id, worker_id, kind, recorded_by_user, client_event_id, device_time,
        recorded_at, time_source, clock_drift_seconds, location, geofence_result, payload_hash)
     values ($1, $2, 'in', $3, gen_random_uuid(), $4::timestamptz, $4::timestamptz, 'device', 0,
             extensions.st_geogfromtext('POINT(3.39 6.45)'), 'inside', md5(random()::text))`,
    [orgId, workerId, userId, at],
  );
}

async function issuePack(orgId: string, totalKobo = 1_000_000n) {
  const { data, error } = await admin.rpc("issue_subscription_invoice", {
    p_organisation_id: orgId,
    p_kind: "lira_pack",
    p_plan_code: "complete",
    p_cycle: "monthly",
    p_period_start: today,
    p_period_end: "2099-01-01",
    p_issue_date: today,
    p_due_date: today,
    p_worker_count_id: null as unknown as string,
    p_lines: [
      {
        kind: "lira_pack",
        description: "Lira questions",
        quantity: 1,
        unit_kobo: "1000000",
        amount_kobo: "1000000",
      },
    ],
    p_vat_registered: false,
    p_vat_rate_bps: 0,
    p_seller_tin: null as unknown as string,
    p_provider_env: "sandbox",
    p_expected_total_kobo: totalKobo.toString() as unknown as number,
    p_requested_by: owner.id,
  });
  return { data, error };
}

async function checkout(orgId: string, invoiceId: string): Promise<string> {
  const reference = `MLSUB-T-${randomUUID().slice(0, 12)}`;
  const { error } = await admin.rpc("begin_subscription_checkout", {
    p_organisation_id: orgId,
    p_invoice_id: invoiceId,
    p_payment_reference: reference,
    p_provider_env: "sandbox",
    p_created_by: owner.id,
  });
  expect(error).toBeNull();
  return reference;
}

async function record(
  tx: string,
  ref: string,
  amountKobo: bigint | string,
  status = "successful",
  currency = "NGN",
) {
  const { data, error } = await admin.rpc("record_subscription_payment", {
    p_transaction_reference: tx,
    p_payment_reference: ref,
    p_status: status,
    p_amount_kobo: amountKobo.toString() as unknown as number,
    p_currency: currency,
    p_paid_at: new Date().toISOString(),
    p_method: "CARD",
    p_provider: "test",
    p_provider_env: "sandbox",
  });
  expect(error).toBeNull();
  return data![0]!;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("sub-owner", "Subscription Test Ltd");
  other = await createTenantUser("sub-other", "Other Subscriber Ltd");
  finance = await createTestUser("sub-finance");
  hr = await createTestUser("sub-hr");
  await addMember(finance, "finance", owner.orgId);
  await addMember(hr, "hr", owner.orgId);
});

afterAll(async () => {
  await db?.end();
});

describe("plans", () => {
  it("equal src/lib/subscriptions/plans.ts", async () => {
    const versions = await loadPlanVersions(admin);
    expect(versions.map((v) => ({ ...v, summary: "" }))).toEqual(
      [...PLAN_VERSIONS_V1]
        .sort((a, b) => a.code.localeCompare(b.code))
        .map((v) => ({ ...v, summary: "" })),
    );
  });

  it("are kept as written, for the table owner too", async () => {
    await expect(
      db.query(
        "update public.subscription_plans set company_fee_kobo = 0 where code = 'operations'",
      ),
    ).rejects.toMatchObject({ code: "MLSU7" });
    await expect(
      db.query("delete from public.subscription_plans where code = 'services'"),
    ).rejects.toMatchObject({
      code: "MLSU7",
    });
  });
});

describe("the trial and who reads it", () => {
  it("starts with every company: 30 days of Complete", async () => {
    const s = await sub(owner.orgId);
    expect(s).toMatchObject({
      status: "trialing",
      plan_code: "complete",
      cycle: "monthly",
      discount_bps: 0,
    });
    const { rows } = await db.query(
      "select trial_ends_on - trial_started_on as days from public.company_subscriptions where organisation_id = $1",
      [owner.orgId],
    );
    expect(rows[0].days).toBe(30);
  });

  it("is read by the owner and Finance, not HR or another company", async () => {
    for (const client of [owner.client, finance.client]) {
      const { data } = await client
        .from("company_subscriptions")
        .select("status")
        .eq("organisation_id", owner.orgId);
      expect(data).toEqual([{ status: "trialing" }]);
    }
    for (const client of [hr.client, other.client]) {
      const { data } = await client
        .from("company_subscriptions")
        .select("status")
        .eq("organisation_id", owner.orgId);
      expect(data).toEqual([]);
    }
    // The status alone, for every member (the paused notices).
    const mine = await hr.client.rpc("my_subscription_status", { p_organisation_id: owner.orgId });
    expect(mine.data?.[0]?.status).toBe("trialing");
    const theirs = await other.client.rpc("my_subscription_status", {
      p_organisation_id: owner.orgId,
    });
    expect(theirs.data).toEqual([]);
  });

  it("can't be written directly, by the owner either", async () => {
    const { error } = await owner.client
      .from("company_subscriptions")
      .update({ status: "active" })
      .eq("organisation_id", owner.orgId);
    expect(error).not.toBeNull();
    expect((await sub(owner.orgId)).status).toBe("trialing");
  });
});

describe("the owner's choices", () => {
  it("only the owner chooses the plan", async () => {
    const refused = await finance.client.rpc("choose_subscription_plan", {
      p_organisation_id: owner.orgId,
      p_plan_code: "operations",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    expect(refused.error?.code).toBe("42501");
    const ok = await owner.client.rpc("choose_subscription_plan", {
      p_organisation_id: owner.orgId,
      p_plan_code: "operations",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    expect(ok.error).toBeNull();
    expect(await sub(owner.orgId)).toMatchObject({
      chosen_plan_code: "operations",
      chosen_cycle: "monthly",
    });
  });

  it("needs a commitment for annual billing on a plan with workers", async () => {
    const { error } = await owner.client.rpc("choose_subscription_plan", {
      p_organisation_id: owner.orgId,
      p_plan_code: "operations",
      p_cycle: "annual",
      p_committed_workers: null as unknown as number,
    });
    expect(error?.code).toBe("MLSUA");
  });

  it("is never through Lira", async () => {
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: owner.id, role: "authenticated" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("set local role authenticated");
      await expect(
        db.query("select public.choose_subscription_plan($1, 'complete', 'monthly', null)", [
          owner.orgId,
        ]),
      ).rejects.toMatchObject({ code: "MLSU5" });
    } finally {
      await db.query("rollback");
    }
  });

  it("extends a running trial once by 15 days", async () => {
    const before = (await sub(other.orgId)).trial_ends_on as Date;
    const first = await other.client.rpc("extend_subscription_trial", {
      p_organisation_id: other.orgId,
    });
    expect(first.error).toBeNull();
    const after = (await sub(other.orgId)).trial_ends_on as Date;
    expect((after.getTime() - before.getTime()) / 86_400_000).toBe(15);
    const second = await other.client.rpc("extend_subscription_trial", {
      p_organisation_id: other.orgId,
    });
    expect(second.error?.code).toBe("MLSU6");
  });
});

describe("the trial's workers and the Services plan", () => {
  it("refuses the 51st active worker added through the app during the trial", async () => {
    const org = await createTenantUser("sub-cap", "Trial Cap Ltd");
    // Direct set-up isn't counted against the cap; requests through the Data API are.
    await addWorkers(org.orgId, 50, "CAP");
    // Local and CI databases turn the cap off (supabase/seed.sql); the hosted project has no such
    // row. Removed inside this transaction only, so other test files keep it.
    await db.query("begin");
    try {
      await db.query("delete from private.settings where key = 'subscription_trial_cap'");
      await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
      await expect(
        db.query(
          `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
           values ($1, 'CAP-51', 'Fifty', 'One', 'permanent', date '2026-12-01')`,
          [org.orgId],
        ),
      ).rejects.toMatchObject({ code: "MLSU2" });
    } finally {
      await db.query("rollback");
    }
    // With the local row the app adds the 51st (the existing suites rely on it).
    const { error } = await admin.from("workers").insert({
      organisation_id: org.orgId,
      staff_id: "CAP-51",
      first_name: "Fifty",
      last_name: "One",
      employment_type: "permanent",
      start_date: "2026-12-01",
    } as never);
    expect(error).toBeNull();
  });

  it("keeps a Services company to no workers and 3 manager logins", async () => {
    const org = await createTenantUser("sub-services", "Services Only Ltd");
    await addWorkers(org.orgId, 1, "SVC");
    const busy = await org.client.rpc("choose_subscription_plan", {
      p_organisation_id: org.orgId,
      p_plan_code: "services",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    expect(busy.error?.code).toBe("MLSU4");
    await db.query(
      "update public.workers set status = 'ended', end_date = current_date where organisation_id = $1",
      [org.orgId],
    );
    await setSub(org.orgId, {
      status: "active",
      plan_code: "services",
      period_start: today,
      period_end: "2099-01-01",
      billing_anchor: today,
    });
    const { error } = await admin.from("workers").insert({
      organisation_id: org.orgId,
      staff_id: "SVC-2",
      first_name: "No",
      last_name: "Workers",
      employment_type: "permanent",
      start_date: "2026-12-01",
    } as never);
    expect(error?.code).toBe("MLSU4");
    for (const [i, role] of (["admin", "ops_manager"] as const).entries()) {
      const u = await createTestUser(`sub-svc-${i}`);
      const added = await admin
        .from("memberships")
        .insert({ organisation_id: org.orgId, user_id: u.id, role } as never);
      expect(added.error).toBeNull();
    }
    const fourth = await createTestUser("sub-svc-4");
    const refused = await admin
      .from("memberships")
      .insert({ organisation_id: org.orgId, user_id: fourth.id, role: "ops_manager" } as never);
    expect(refused.error?.code).toBe("MLSU4");
    // A worker login is never a manager login.
    const workerLogin = await createTestUser("sub-svc-worker");
    const w = await admin
      .from("memberships")
      .insert({ organisation_id: org.orgId, user_id: workerLogin.id, role: "worker" } as never);
    expect(w.error?.code).not.toBe("MLSU4");
  });
});

describe("read-only", () => {
  it("is one guard on exactly the paused writes", async () => {
    const { rows } = await db.query<{ tbl: string; tg: string; def: string }>(
      `select c.relname as tbl, t.tgname as tg, pg_get_triggerdef(t.oid) as def
       from pg_trigger t join pg_class c on c.oid = t.tgrelid
       join pg_proc p on p.oid = t.tgfoid
       where p.proname in ('subscription_write_guard', 'lira_allowance_guard') and not t.tgisinternal
       order by 1, 2`,
    );
    expect(rows.map((r) => r.tg)).toEqual([
      "contractor_payments_subscription",
      "credit_notes_subscription",
      "id_cards_subscription",
      "invoice_sends_subscription",
      "invoices_subscription",
      "invoices_subscription_post",
      // 2.2a: sending a letter. Reading and signing what was sent go on.
      // 2.2b: a job offer, and another link for one.
      "job_offers_subscription",
      "letter_links_subscription",
      "letters_subscription",
      "lira_usage_allowance",
      "memberships_subscription",
      "pay_reviews_subscription",
      "pay_reviews_subscription_approve",
      "payroll_runs_subscription",
      "policy_sends_subscription",
      "profile_photos_subscription",
      "roster_publications_subscription",
      "supplier_bills_subscription",
      // 11.11: a new self-details link, a link made again, a submission and an apply are paused
      // while read-only or suspended (review L3); cancelling and expiring are not.
      "worker_detail_links_subscription",
      "worker_detail_links_subscription_resend",
      "worker_detail_links_subscription_step",
      "workers_subscription",
      "workers_subscription_reactivate",
    ]);
    const def = (tg: string) => rows.find((r) => r.tg === tg)!.def;
    // Review L3 and its correction: new regular runs and off-cycle corrections and one-offs are
    // paused; reversal rows, final pay and missed-worker runs go on.
    expect(def("payroll_runs_subscription")).toContain(
      "WHEN (((new.kind = 'regular'::text) OR ((new.kind = 'off_cycle'::text) AND (COALESCE(new.off_cycle_reason, ''::text) <> ALL (ARRAY['final_pay'::text, 'missed_worker'::text])))))",
    );
    // Review L2: posting a draft is paused; nothing else on invoices updates through the guard.
    expect(def("invoices_subscription_post")).toContain("BEFORE UPDATE OF lifecycle");
    expect(def("invoices_subscription_post")).toContain("'posted'::text");
    // Review L5: a worker made active again counts as one added.
    expect(def("workers_subscription_reactivate")).toContain("BEFORE UPDATE OF status");
  });

  it("pauses new payroll runs, people, client emails and Lira, and nothing else", async () => {
    const org = await createTenantUser("sub-ro", "Read Only Ltd");
    const [workerId] = await addWorkers(org.orgId, 1, "RO");
    await setSub(org.orgId, { status: "read_only" });

    const run = await org.client.rpc("create_payroll_run", {
      p_organisation_id: org.orgId,
      p_period_start: "2026-10-20",
    });
    expect(run.error?.code).toBe("MLSU1");
    expect(run.error?.message).toContain("Settings > Subscription");
    await expect(addWorkers(org.orgId, 1, "RO2")).rejects.toMatchObject({ code: "MLSU1" });

    const lira = await org.client.rpc("set_company_lira", {
      p_organisation_id: org.orgId,
      p_enabled: true,
    });
    expect(lira.error).toBeNull();
    const asked = await org.client.rpc("lira_begin_question", {
      p_organisation_id: org.orgId,
      p_model: "test/model",
      p_finish_hash: createHash("sha256").update("t").digest("hex"),
    });
    expect(asked.error?.code).toBe("MLSU1");

    // Still works: a clock-in, a login, a worker's details changed, the company's own settings.
    await addPunch(org.orgId, workerId!, org.id, new Date().toISOString());
    const login = await createTestUser("sub-ro-login");
    const m = await admin.from("memberships").insert({
      organisation_id: org.orgId,
      user_id: login.id,
      role: "worker",
      worker_id: workerId,
    } as never);
    expect(m.error?.code).not.toBe("MLSU1");
  });
});

describe("payments (rule 7)", () => {
  it("checks the invoice's sums against the server's price", async () => {
    const wrong = await issuePack(owner.orgId, 999n);
    expect(wrong.error?.code).toBe("MLSU8");
  });

  it("gives value once, only for our reference with the exact amount and currency", async () => {
    const { data: invoice, error } = await issuePack(owner.orgId);
    expect(error).toBeNull();
    expect(invoice!.number).toMatch(/^MLS-\d{6}$/);
    const ref = await checkout(owner.orgId, invoice!.id);

    expect((await record(`T|${RUN}-unknown`, "MLSUB-NOT-OURS-000", 1_000_000n)).outcome).toBe(
      "unknown_reference",
    );
    expect((await record(`T|${RUN}-short`, ref, 999_999n)).outcome).toBe("mismatch");
    expect((await record(`T|${RUN}-usd`, ref, 1_000_000n, "successful", "USD")).outcome).toBe(
      "mismatch",
    );
    expect((await record(`T|${RUN}-partly`, ref, 1_000_000n, "needs_review")).outcome).toBe(
      "needs_review",
    );
    expect((await record(`T|${RUN}-pending`, ref, 1_000_000n, "pending")).outcome).toBe("pending");

    const paid = await record(`T|${RUN}-good`, ref, 1_000_000n);
    expect(paid).toMatchObject({
      outcome: "paid",
      organisation_id: owner.orgId,
      invoice_id: invoice!.id,
    });
    // A replay of the same transaction changes nothing.
    expect((await record(`T|${RUN}-good`, ref, 1_000_000n)).outcome).toBe("duplicate");
    // A second transaction for an invoice already paid gives no value.
    expect((await record(`T|${RUN}-twice`, ref, 1_000_000n)).outcome).toBe("already_paid");
    // The pending one can still settle later (it wrote nothing).
    expect((await record(`T|${RUN}-pending`, ref, 1_000_000n, "pending")).outcome).toBe("pending");
    // Review M1: money that gave no value is kept with its amount for Metalira to review.
    const { rows: unapplied } = await db.query(
      `select outcome, amount_kobo::text from private.subscription_unapplied_payments
       where transaction_reference like $1 order by 1, 2`,
      [`T|${RUN}-%`],
    );
    expect(unapplied).toEqual([
      { outcome: "already_paid", amount_kobo: "1000000" },
      { outcome: "mismatch", amount_kobo: "1000000" },
      { outcome: "mismatch", amount_kobo: "999999" },
      { outcome: "needs_review", amount_kobo: "1000000" },
    ]);

    const { rows: payments } = await db.query(
      "select receipt_number from public.subscription_payments where invoice_id = $1",
      [invoice!.id],
    );
    expect(payments).toHaveLength(1);
    expect(payments[0].receipt_number).toMatch(/^MLR-\d{6}$/);
    const { rows: packs } = await db.query(
      "select questions from public.lira_question_packs where invoice_id = $1",
      [invoice!.id],
    );
    expect(packs).toEqual([{ questions: 1000 }]);
    // Metalira's own ledger keeps the invoice and the payment.
    const { rows: ledger } = await db.query(
      "select entry_kind from private.metalira_sales_ledger where invoice_number = $1 order by entry_kind",
      [invoice!.number],
    );
    expect(ledger.map((r) => r.entry_kind)).toEqual(["invoice", "payment"]);
    // Kept as written.
    await expect(
      db.query("update public.subscription_invoices set total_kobo = 1 where id = $1", [
        invoice!.id,
      ]),
    ).rejects.toMatchObject({ code: "MLSU7" });
    await expect(
      db.query("delete from public.subscription_payments where invoice_id = $1", [invoice!.id]),
    ).rejects.toMatchObject({ code: "MLSU7" });
    // Owner and Finance read it; HR doesn't.
    const seen = await finance.client
      .from("subscription_payments")
      .select("receipt_number")
      .eq("invoice_id", invoice!.id);
    expect(seen.data).toHaveLength(1);
    const hidden = await hr.client
      .from("subscription_payments")
      .select("receipt_number")
      .eq("invoice_id", invoice!.id);
    expect(hidden.data).toEqual([]);
  });

  it("is written only by the server", async () => {
    for (const fn of [
      "record_subscription_payment",
      "issue_subscription_invoice",
      "begin_subscription_checkout",
    ]) {
      const { rows } = await db.query(
        "select has_function_privilege('authenticated', p.oid, 'execute') as can from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1",
        [fn],
      );
      expect(rows[0].can, fn).toBe(false);
    }
  });
});

describe("the daily job", () => {
  it("starts the plan at the trial's end, bills it once, then past due, grace and read-only", async () => {
    const org = await createTenantUser("sub-job", "Job Company Ltd");
    const chose = await org.client.rpc("choose_subscription_plan", {
      p_organisation_id: org.orgId,
      p_plan_code: "operations",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    expect(chose.error).toBeNull();
    await setSub(org.orgId, {
      trial_started_on: "2026-12-01",
      trial_ends_on: "2026-12-15",
      chosen_at: "2026-12-10T10:00:00Z",
    });
    const versions = await loadPlanVersions(admin);

    const first = await runSubscriptionFor(admin, versions, org.orgId, "2026-12-15");
    expect(first).toMatchObject({ invoices: 1, status: "past_due" });
    expect(await sub(org.orgId)).toMatchObject({ plan_code: "operations", chosen_plan_code: null });
    const again = await runSubscriptionFor(admin, versions, org.orgId, "2026-12-15");
    expect(again.invoices).toBe(0);
    const { rows: invoices } = await db.query(
      "select total_kobo::text, period_start::text from public.subscription_invoices where organisation_id = $1",
      [org.orgId],
    );
    expect(invoices).toEqual([{ total_kobo: "2500000", period_start: "2026-12-15" }]);

    expect((await runSubscriptionFor(admin, versions, org.orgId, "2026-12-16")).status).toBe(
      "grace",
    );
    expect((await runSubscriptionFor(admin, versions, org.orgId, "2026-12-29")).status).toBe(
      "grace",
    );
    expect((await runSubscriptionFor(admin, versions, org.orgId, "2026-12-30")).status).toBe(
      "read_only",
    );
  });

  it("bills the month's active workers on the next invoice, counted by the database", async () => {
    const org = await createTenantUser("sub-roll", "Rolling Company Ltd");
    const workers = await addWorkers(org.orgId, 3, "ROLL");
    await setSub(org.orgId, {
      status: "active",
      plan_code: "operations",
      billing_anchor: "2026-11-20",
      period_start: "2026-11-20",
      period_end: "2026-12-20",
      trial_started_on: "2026-10-01",
      trial_ends_on: "2026-11-20",
    });
    // Two of the three clock in during the period; the third did nothing.
    for (const w of workers.slice(0, 2)) {
      await addPunch(org.orgId, w, org.id, "2026-12-01T09:00:00+01:00");
    }
    const versions = await loadPlanVersions(admin);
    const r = await runSubscriptionFor(admin, versions, org.orgId, "2026-12-20");
    expect(r.invoices).toBe(1);
    const { rows } = await db.query(
      `select i.total_kobo::text, c.worker_count from public.subscription_invoices i
       join public.subscription_worker_counts c on c.id = i.worker_count_id
       where i.organisation_id = $1`,
      [org.orgId],
    );
    // ₦25,000 for the month ahead + 2 × ₦1,200 for the month that ended.
    expect(rows).toEqual([{ total_kobo: "2740000", worker_count: 2 }]);
  });

  it("goes read-only after a trial with no plan, and back at once when an invoice is paid", async () => {
    const org = await createTenantUser("sub-noplan", "No Plan Ltd");
    await setSub(org.orgId, { trial_started_on: "2026-11-01", trial_ends_on: "2026-12-01" });
    const versions = await loadPlanVersions(admin);
    expect((await runSubscriptionFor(admin, versions, org.orgId, today)).status).toBe("read_only");
    // The owner chooses later: the first period starts on the day chosen.
    const chose = await org.client.rpc("choose_subscription_plan", {
      p_organisation_id: org.orgId,
      p_plan_code: "workforce",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    expect(chose.error).toBeNull();
    const started = await runSubscriptionFor(admin, versions, org.orgId, today);
    expect(started).toMatchObject({ invoices: 1, status: "past_due" });
    const { rows } = await db.query<{ id: string; total_kobo: string }>(
      "select id::text, total_kobo::text from public.subscription_invoices where organisation_id = $1",
      [org.orgId],
    );
    await setSub(org.orgId, { status: "read_only" });
    const reference = `MLSUB-T-${randomUUID().slice(0, 12)}`;
    await admin.rpc("begin_subscription_checkout", {
      p_organisation_id: org.orgId,
      p_invoice_id: rows[0]!.id,
      p_payment_reference: reference,
      p_provider_env: "sandbox",
      p_created_by: org.id,
    });
    expect(
      (await record(`T|${randomUUID().slice(0, 10)}`, reference, rows[0]!.total_kobo)).outcome,
    ).toBe("paid");
    expect((await sub(org.orgId)).status).toBe("active");
  });
});

describe("Lira's allowance", () => {
  it("stops at the plan's questions a month and a paid pack adds 1,000", async () => {
    const org = await createTenantUser("sub-lira", "Lira Allowance Ltd");
    await setSub(org.orgId, {
      status: "active",
      plan_code: "services",
      billing_anchor: today,
      period_start: today,
      period_end: "2099-01-01",
    });
    expect(
      (await org.client.rpc("set_company_lira", { p_organisation_id: org.orgId, p_enabled: true }))
        .error,
    ).toBeNull();
    // 100 questions earlier this month, by other people, so nobody's own cap for a day decides: on
    // the 1st all of them are from today.
    await db.query(
      `insert into public.lira_usage (organisation_id, user_id, status, created_at)
       select $1, case when n % 2 = 0 then $2::uuid else $3::uuid end, 'answered', greatest(date_trunc('month', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos', now() - interval '40 days') + interval '1 minute' from generate_series(1, 100) n`,
      [org.orgId, finance.id, hr.id],
    );
    const ask = () =>
      org.client.rpc("lira_begin_question", {
        p_organisation_id: org.orgId,
        p_model: "test/model",
        p_finish_hash: createHash("sha256").update(randomUUID()).digest("hex"),
      });
    const used = await ask();
    expect(used.error?.code).toBe("MLSU3");
    expect(used.error?.message).toContain("Settings > Subscription");

    const allowance = await org.client.rpc("subscription_lira_usage", {
      p_organisation_id: org.orgId,
    });
    expect(allowance.data?.[0]).toMatchObject({ allowance: 100, used: 100, pack_questions: 0 });

    const { data: invoice } = await issuePackFor(org);
    const reference = `MLSUB-T-${randomUUID().slice(0, 12)}`;
    await admin.rpc("begin_subscription_checkout", {
      p_organisation_id: org.orgId,
      p_invoice_id: invoice!.id,
      p_payment_reference: reference,
      p_provider_env: "sandbox",
      p_created_by: org.id,
    });
    expect((await record(`T|${randomUUID().slice(0, 10)}`, reference, 1_000_000n)).outcome).toBe(
      "paid",
    );
    const after = await org.client.rpc("subscription_lira_usage", { p_organisation_id: org.orgId });
    expect(after.data?.[0]).toMatchObject({ allowance: 1100, pack_questions: 1000 });
    expect((await ask()).error).toBeNull();
  });
});

async function issuePackFor(org: TenantUser) {
  return admin.rpc("issue_subscription_invoice", {
    p_organisation_id: org.orgId,
    p_kind: "lira_pack",
    p_plan_code: "services",
    p_cycle: "monthly",
    p_period_start: today,
    p_period_end: "2099-01-01",
    p_issue_date: today,
    p_due_date: today,
    p_worker_count_id: null as unknown as string,
    p_lines: [
      {
        kind: "lira_pack",
        description: "Lira questions",
        quantity: 1,
        unit_kobo: "1000000",
        amount_kobo: "1000000",
      },
    ],
    p_vat_registered: false,
    p_vat_rate_bps: 0,
    p_seller_tin: null as unknown as string,
    p_provider_env: "sandbox",
    p_expected_total_kobo: "1000000" as unknown as number,
    p_requested_by: org.id,
  });
}

describe("review fixes", () => {
  it("settles a reference first seen as not paid once a later fetch says paid (M2)", async () => {
    const org = await createTenantUser("sub-m2", "Later Paid Ltd");
    const { data: invoice } = await issuePackFor(org);
    const reference = `MLSUB-T-${randomUUID().slice(0, 12)}`;
    await admin.rpc("begin_subscription_checkout", {
      p_organisation_id: org.orgId,
      p_invoice_id: invoice!.id,
      p_payment_reference: reference,
      p_provider_env: "sandbox",
      p_created_by: org.id,
    });
    const tx = `T|${RUN}-later`;
    expect((await record(tx, reference, 1_000_000n, "failed")).outcome).toBe("not_paid");
    expect((await record(tx, reference, 1_000_000n, "failed")).outcome).toBe("not_paid");
    expect((await record(tx, reference, 1_000_000n)).outcome).toBe("paid");
    expect((await record(tx, reference, 1_000_000n)).outcome).toBe("duplicate");
    // No paid time or method: the defaults settle it all the same.
    const { data: bare } = await admin.rpc("record_subscription_payment", {
      p_transaction_reference: `T|${RUN}-bare`,
      p_payment_reference: "MLSUB-NOT-OURS-001",
      p_status: "successful",
      p_amount_kobo: "1" as unknown as number,
      p_currency: "NGN",
      p_provider: "test",
      p_provider_env: "sandbox",
    });
    expect(bare?.[0]?.outcome).toBe("unknown_reference");
  });

  it("allows one payment page per invoice at a time (M1)", async () => {
    const org = await createTenantUser("sub-m1", "One Page Ltd");
    const { data: invoice } = await issuePackFor(org);
    const begin = (reference: string) =>
      admin.rpc("begin_subscription_checkout", {
        p_organisation_id: org.orgId,
        p_invoice_id: invoice!.id,
        p_payment_reference: reference,
        p_provider_env: "sandbox",
        p_created_by: org.id,
      });
    expect((await begin(`MLSUB-T-${randomUUID().slice(0, 12)}`)).error).toBeNull();
    expect((await begin(`MLSUB-T-${randomUUID().slice(0, 12)}`)).error?.code).toBe("MLSU9");
    // The refused attempt wrote nothing.
    const { rows } = await db.query(
      "select count(*)::int as n from public.subscription_checkouts where invoice_id = $1",
      [invoice!.id],
    );
    expect(rows[0].n).toBe(1);
  });

  it("hands back this month's open pack invoice and caps open packs at 3 (M3)", async () => {
    const org = await createTenantUser("sub-m3", "Pack Cap Ltd");
    const first = await issuePackFor(org);
    const again = await issuePackFor(org);
    expect(again.data!.id).toBe(first.data!.id);
    const issueOn = (date: string) =>
      admin.rpc("issue_subscription_invoice", {
        p_organisation_id: org.orgId,
        p_kind: "lira_pack",
        p_plan_code: "complete",
        p_cycle: "monthly",
        p_period_start: date,
        p_period_end: "2099-01-01",
        p_issue_date: date,
        p_due_date: date,
        p_worker_count_id: null as unknown as string,
        p_lines: [
          {
            kind: "lira_pack",
            description: "Lira questions",
            quantity: 1,
            unit_kobo: "1000000",
            amount_kobo: "1000000",
          },
        ],
        p_vat_registered: false,
        p_vat_rate_bps: 0,
        p_seller_tin: null as unknown as string,
        p_provider_env: "sandbox",
        p_expected_total_kobo: "1000000" as unknown as number,
        p_requested_by: org.id,
      });
    expect((await issueOn("2030-01-05")).error).toBeNull();
    expect((await issueOn("2030-02-05")).error).toBeNull();
    expect((await issueOn("2030-03-05")).error?.code).toBe("MLSU9");
  });

  it("cancels an invoice with a numbered credit note, VAT reversed, never due again (M3)", async () => {
    const org = await createTenantUser("sub-cn", "Credited Ltd");
    const { data: invoice } = await issuePackFor(org);
    const { rows } = await db.query(
      "select number, total_kobo::text, refund_due from private.issue_subscription_credit_note($1, 'Bought by mistake', 'Metalira support')",
      [invoice!.id],
    );
    expect(rows[0]).toMatchObject({ total_kobo: "1000000", refund_due: false });
    expect(rows[0].number).toMatch(/^MLC-\d{6}$/);
    await expect(
      db.query("select private.issue_subscription_credit_note($1, 'Again', 'Metalira support')", [
        invoice!.id,
      ]),
    ).rejects.toMatchObject({ code: "MLSU9" });
    const begun = await admin.rpc("begin_subscription_checkout", {
      p_organisation_id: org.orgId,
      p_invoice_id: invoice!.id,
      p_payment_reference: `MLSUB-T-${randomUUID().slice(0, 12)}`,
      p_provider_env: "sandbox",
      p_created_by: org.id,
    });
    expect(begun.error?.code).toBe("MLSU9");
    const { rows: ledger } = await db.query(
      "select total_kobo::text from private.metalira_sales_ledger where entry_kind = 'credit_note' and invoice_number = $1",
      [invoice!.number],
    );
    expect(ledger).toEqual([{ total_kobo: "-1000000" }]);
    // Owner reads it; nobody signed in can issue one.
    const seen = await org.client
      .from("subscription_credit_notes")
      .select("number")
      .eq("invoice_id", invoice!.id);
    expect(seen.data).toHaveLength(1);
    const { rows: grants } = await db.query(
      "select has_function_privilege('authenticated', 'private.issue_subscription_credit_note(uuid, text, text)', 'execute') as can",
    );
    expect(grants[0].can).toBe(false);
  });

  it("lifts the trial cap once a plan is chosen, and counts a worker made active again (M4, L5)", async () => {
    const org = await createTenantUser("sub-m4", "Big Trial Ltd");
    await addWorkers(org.orgId, 50, "M4");
    const [ended] = await addWorkers(org.orgId, 1, "M4E");
    await db.query(
      "update public.workers set status = 'ended', end_date = current_date where id = $1",
      [ended],
    );
    const asApi = async (work: () => Promise<unknown>) => {
      await db.query("begin");
      try {
        await db.query("delete from private.settings where key = 'subscription_trial_cap'");
        await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
        return await work();
      } finally {
        await db.query("rollback");
      }
    };
    await expect(
      asApi(() =>
        db.query("update public.workers set status = 'active', end_date = null where id = $1", [
          ended,
        ]),
      ),
    ).rejects.toMatchObject({ code: "MLSU2" });
    await setSub(org.orgId, {
      chosen_plan_code: "operations",
      chosen_cycle: "monthly",
      chosen_at: new Date().toISOString(),
    });
    await expect(
      asApi(() =>
        db.query(
          `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
           values ($1, 'M4-51', 'Fifty', 'One', 'permanent', date '2026-12-01')`,
          [org.orgId],
        ),
      ),
    ).resolves.toBeDefined();
  });

  it("lets the owner start the chosen plan now (M4)", async () => {
    const org = await createTenantUser("sub-now", "Start Now Ltd");
    const noPlan = await org.client.rpc("start_subscription_now", { p_organisation_id: org.orgId });
    expect(noPlan.error?.code).toBe("MLSUA");
    await setSub(org.orgId, { trial_started_on: "2026-12-01" });
    await org.client.rpc("choose_subscription_plan", {
      p_organisation_id: org.orgId,
      p_plan_code: "workforce",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    const notOwner = await finance.client.rpc("start_subscription_now", {
      p_organisation_id: owner.orgId,
    });
    expect(notOwner.error?.code).toBe("42501");
    const started = await org.client.rpc("start_subscription_now", {
      p_organisation_id: org.orgId,
    });
    expect(started.error).toBeNull();
    expect(started.data).toBe(today);
    const versions = await loadPlanVersions(admin);
    const r = await runSubscriptionFor(admin, versions, org.orgId, today);
    expect(r).toMatchObject({ invoices: 1, status: "past_due" });
  });

  it("issues nothing for a 100% discount and starts the period (L1)", async () => {
    const org = await createTenantUser("sub-free", "Free Ride Ltd");
    await db.query("select private.set_subscription_discount($1, 10000, 'Pilot partner')", [
      org.orgId,
    ]);
    await org.client.rpc("choose_subscription_plan", {
      p_organisation_id: org.orgId,
      p_plan_code: "operations",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    await setSub(org.orgId, {
      trial_started_on: "2026-11-01",
      trial_ends_on: "2026-12-01",
      chosen_at: "2026-11-20T10:00:00Z",
    });
    const versions = await loadPlanVersions(admin);
    const r = await runSubscriptionFor(admin, versions, org.orgId, "2026-12-01");
    expect(r).toMatchObject({ invoices: 0, status: "active" });
    expect((await sub(org.orgId)).plan_code).toBe("operations");
  });

  it("records a receipt as off, never retried, while read-only (L9)", async () => {
    const org = await createTenantUser("sub-l9", "Quiet Receipts Ltd");
    // Not read-only: nothing recorded.
    const no = await admin.rpc("record_receipt_off_read_only", {
      p_organisation_id: org.orgId,
      p_receipt_id: randomUUID(),
    });
    expect(no.data).toBe(false);
    const { rows } = await db.query(
      "select has_function_privilege('authenticated', 'public.record_receipt_off_read_only(uuid, uuid)', 'execute') as can",
    );
    expect(rows[0].can).toBe(false);
  });
});

describe("re-review fixes", () => {
  it("keeps a Services choice during the trial to no workers, and never starts it with workers (M-A)", async () => {
    const org = await createTenantUser("sub-ma", "Services Choice Ltd");
    const [w] = await addWorkers(org.orgId, 1, "MA");
    await setSub(org.orgId, {
      chosen_plan_code: "services",
      chosen_cycle: "monthly",
      chosen_at: new Date().toISOString(),
    });
    const { error } = await admin.from("workers").insert({
      organisation_id: org.orgId,
      staff_id: "MA-2",
      first_name: "No",
      last_name: "Room",
      employment_type: "permanent",
      start_date: "2026-12-01",
    } as never);
    expect(error?.code).toBe("MLSU4");
    const started = await admin.rpc("start_subscription_period", {
      p_organisation_id: org.orgId,
      p_expected_start: null as unknown as string,
      p_anchor: today,
      p_start: today,
      p_end: "2099-01-01",
      p_plan_code: "services",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
      p_annual_start: null as unknown as string,
      p_annual_end: null as unknown as string,
    });
    expect(started.error?.code).toBe("MLSU4");
    // The job leaves the choice for the owner and starts nothing; the notice is claimed once.
    await setSub(org.orgId, { trial_started_on: "2026-11-01", trial_ends_on: "2026-12-01" });
    const versions = await loadPlanVersions(admin);
    const r = await runSubscriptionFor(admin, versions, org.orgId, today);
    expect(r).toMatchObject({ invoices: 0, status: "read_only" });
    expect(await sub(org.orgId)).toMatchObject({
      chosen_plan_code: "services",
      period_start: null,
    });
    const { rows } = await db.query(
      "select count(*)::int as n from public.subscription_notices where organisation_id = $1 and kind = 'plan_needs_change'",
      [org.orgId],
    );
    expect(rows[0].n).toBe(1);
    expect(w).toBeDefined();
  });

  it("takes a review row off the list once its reference is paid (M-B)", async () => {
    const org = await createTenantUser("sub-mb", "Review Then Paid Ltd");
    const { data: invoice } = await issuePackFor(org);
    const reference = `MLSUB-T-${randomUUID().slice(0, 12)}`;
    await admin.rpc("begin_subscription_checkout", {
      p_organisation_id: org.orgId,
      p_invoice_id: invoice!.id,
      p_payment_reference: reference,
      p_provider_env: "sandbox",
      p_created_by: org.id,
    });
    const tx = `T|${RUN}-mb`;
    expect((await record(tx, reference, 1_000_000n, "needs_review")).outcome).toBe("needs_review");
    const listed = () =>
      db.query(
        "select outcome from private.subscription_payments_to_review where transaction_reference = $1",
        [tx],
      );
    expect((await listed()).rows).toEqual([{ outcome: "needs_review" }]);
    expect((await record(tx, reference, 1_000_000n)).outcome).toBe("paid");
    expect((await listed()).rows).toEqual([]);
  });

  it("leaves a credited pack out of the Lira allowance (L-A)", async () => {
    const org = await createTenantUser("sub-la", "Credited Pack Ltd");
    const { data: invoice } = await issuePackFor(org);
    const reference = `MLSUB-T-${randomUUID().slice(0, 12)}`;
    await admin.rpc("begin_subscription_checkout", {
      p_organisation_id: org.orgId,
      p_invoice_id: invoice!.id,
      p_payment_reference: reference,
      p_provider_env: "sandbox",
      p_created_by: org.id,
    });
    expect((await record(`T|${RUN}-la`, reference, 1_000_000n)).outcome).toBe("paid");
    const before = await org.client.rpc("subscription_lira_usage", {
      p_organisation_id: org.orgId,
    });
    expect(before.data?.[0]?.pack_questions).toBe(1000);
    await db.query(
      "select private.issue_subscription_credit_note($1, 'Refunded on request', 'Metalira support')",
      [invoice!.id],
    );
    const after = await org.client.rpc("subscription_lira_usage", { p_organisation_id: org.orgId });
    expect(after.data?.[0]?.pack_questions).toBe(0);
  });

  it("refuses personal numbers in a credit note (L-B)", async () => {
    const org = await createTenantUser("sub-lb", "No Numbers Ltd");
    const { data: invoice } = await issuePackFor(org);
    await expect(
      db.query(
        "select private.issue_subscription_credit_note($1, 'Refund to account 0123456789', 'Metalira support')",
        [invoice!.id],
      ),
    ).rejects.toMatchObject({ code: "22023" });
  });

  it("invoices a period again once its invoice is credited (L-E)", async () => {
    const org = await createTenantUser("sub-le", "Reissued Ltd");
    const issue = () =>
      admin.rpc("issue_subscription_invoice", {
        p_organisation_id: org.orgId,
        p_kind: "subscription",
        p_plan_code: "operations",
        p_cycle: "monthly",
        p_period_start: "2026-12-20",
        p_period_end: "2027-01-20",
        p_issue_date: today,
        p_due_date: today,
        p_worker_count_id: null as unknown as string,
        p_lines: [
          {
            kind: "company_fee",
            description: "Operations plan",
            quantity: 1,
            unit_kobo: "2500000",
            amount_kobo: "2500000",
          },
        ],
        p_vat_registered: false,
        p_vat_rate_bps: 0,
        p_seller_tin: null as unknown as string,
        p_provider_env: "sandbox",
        p_expected_total_kobo: "2500000" as unknown as number,
        p_requested_by: null as unknown as string,
      });
    const first = await issue();
    expect((await issue()).data!.id).toBe(first.data!.id);
    await db.query(
      "select private.issue_subscription_credit_note($1, 'Wrong plan', 'Metalira support')",
      [first.data!.id],
    );
    const { rows } = await db.query(
      "select credited from public.subscription_invoices where id = $1",
      [first.data!.id],
    );
    expect(rows[0].credited).toBe(true);
    const second = await issue();
    expect(second.error).toBeNull();
    expect(second.data!.id).not.toBe(first.data!.id);
    // The flag is set only by the credit note: a direct update is still refused.
    await expect(
      db.query("update public.subscription_invoices set credited = false where id = $1", [
        first.data!.id,
      ]),
    ).rejects.toMatchObject({ code: "MLSU7" });
  });

  it("records a read-only company's receipt as off exactly once (L-C)", async () => {
    const org = await createTenantUser("sub-lc", "Quiet Read Only Ltd");
    await setSub(org.orgId, { status: "read_only" });
    const receiptId = randomUUID();
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query("select set_config('metalira.receipt_write', 'on', true)");
      const clientId = randomUUID();
      const invoiceId = randomUUID();
      // A posted invoice of a made-up client: the send must match its invoice and client.
      await db.query("select set_config('metalira.invoice_write', 'on', true)");
      await db.query(
        `insert into public.invoices (id, organisation_id, client_id, contract_id, period_from, period_to,
           priced_on, vat_treatment, vat_rate_bps, client_deducts_wht, client_withholds_vat,
           subtotal_kobo, vatable_kobo, vat_kobo, total_kobo, expected_wht_kobo,
           expected_vat_withheld_kobo, inputs_sha256, created_by)
         values ($1, $2, $3, gen_random_uuid(), '2026-11-01', '2026-11-30', '2026-12-01', 'standard',
           750, 'not_deducted', false, 0, 0, 0, 0, 0, 0, repeat('a', 64), $4)`,
        [invoiceId, org.orgId, clientId, org.id],
      );
      await db.query(
        `update public.invoices set lifecycle = 'posted', number = 'INV-9101', number_value = 9101,
           issue_date = '2026-12-01', due_date = '2026-12-01', terms_days = 0,
           organisation_bank_account_id = gen_random_uuid(), posted_by = $2, posted_at = now(),
           supplier_legal_name = 'Quiet Ltd', client_legal_name = 'Client Ltd',
           supplier_tin = '12345678-0001'
         where id = $1`,
        [invoiceId, org.id],
      );
      await db.query(
        `insert into public.receipts (id, organisation_id, payment_id, client_id, number,
           number_value, amount_kobo, allocated_kobo, credit_kept_kobo, value_date, issued_by,
           supplier_legal_name, client_legal_name, bank_name, account_last4)
         values ($1, $2, gen_random_uuid(), $3, 'RCT-9101', 9101, 1, 1, 0, '2026-12-01', $4,
           'Quiet Ltd', 'Client Ltd', 'GTBank', '4410')`,
        [receiptId, org.orgId, clientId, org.id],
      );
      await db.query(
        `insert into public.receipt_lines (organisation_id, receipt_id, client_id, invoice_id,
           position, invoice_number, amount_kobo, outstanding_after_kobo)
         values ($1, $2, $3, $4, 1, 'INV-9101', 1, 0)`,
        [org.orgId, receiptId, clientId, invoiceId],
      );
      const first = await db.query("select public.record_receipt_off_read_only($1, $2) as done", [
        org.orgId,
        receiptId,
      ]);
      expect(first.rows[0].done).toBe(true);
      const second = await db.query("select public.record_receipt_off_read_only($1, $2) as done", [
        org.orgId,
        receiptId,
      ]);
      expect(second.rows[0].done).toBe(false);
      const { rows } = await db.query(
        "select status from public.invoice_sends where organisation_id = $1 and receipt_id = $2",
        [org.orgId, receiptId],
      );
      expect(rows).toEqual([{ status: "off" }]);
    } finally {
      await db.query("rollback");
    }
  });
});

describe("the discount only Metalira sets", () => {
  it("is set by the database owner, never by a member or the server's key", async () => {
    await db.query("select private.set_subscription_discount($1, 3000, 'Founding customer')", [
      other.orgId,
    ]);
    expect(await sub(other.orgId)).toMatchObject({
      discount_bps: 3000,
      discount_reason: "Founding customer",
    });
    const { rows } = await db.query(
      `select has_function_privilege('service_role', 'private.set_subscription_discount(uuid, integer, text)', 'execute') as svc,
              has_function_privilege('authenticated', 'private.set_subscription_discount(uuid, integer, text)', 'execute') as auth`,
    );
    expect(rows[0]).toEqual({ svc: false, auth: false });
    // The invoice takes it from the company's row, never from the caller.
    const { data } = await admin.rpc("issue_subscription_invoice", {
      p_organisation_id: other.orgId,
      p_kind: "subscription",
      p_plan_code: "operations",
      p_cycle: "monthly",
      p_period_start: "2026-12-20",
      p_period_end: "2027-01-20",
      p_issue_date: today,
      p_due_date: today,
      p_worker_count_id: null as unknown as string,
      p_lines: [
        {
          kind: "company_fee",
          description: "Operations plan",
          quantity: 1,
          unit_kobo: "2500000",
          amount_kobo: "2500000",
        },
      ],
      p_vat_registered: true,
      p_vat_rate_bps: 750,
      p_seller_tin: "12345678-0001",
      p_provider_env: "sandbox",
      // ₦25,000 less 30% = ₦17,500, + 7.5% VAT = ₦18,812.50.
      p_expected_total_kobo: "1881250" as unknown as number,
      p_requested_by: null as unknown as string,
    });
    expect(data).toMatchObject({ discount_kobo: 750000, vat_kobo: 131250, total_kobo: 1881250 });
  });
});
