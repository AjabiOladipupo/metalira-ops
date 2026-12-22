/**
 * Slice 11.16, "Cancel my plan" (docs/PHASE_11.md "11.16"; migration 20261223120000_cancel_plan.sql),
 * against the real database and the server's own spec and daily job. No payment provider is ever
 * called: payments are recorded through the definer the webhook uses, with fake references.
 * - Who: only the company's owner cancels or undoes (Finance, HR, an admin, a super admin, another
 *   company's owner and the secret key are refused); never through Lira (MLSU5); nobody writes the
 *   table over the Data API.
 * - The date: a trial's end during a trial, the monthly period's end, the annual year's end; a plan
 *   that ends today, a read-only account and a closed one have nothing to cancel.
 * - Audit: the row change and the spec's own event, with the owner as the actor.
 * - While pending: the plan can't be chosen, the trial can't end early, no period can start at or
 *   after the effective date (MLSY4); a trial's effective date follows an extension.
 * - The daily job: no invoice for the next period; at the effective date the subscription goes back
 *   to "no paid period" and read-only (MLSU1 pauses new work), nothing is deleted or refunded; an
 *   invoice already raised and paid keeps the period it paid for; an annual plan's last month of
 *   extra workers is still invoiced; undo before the date restores renewal; choosing a plan after
 *   it ended starts a new period.
 * - Money review H1: on monthly billing the last month's active workers (billed in arrears) get a
 *   final extra_workers invoice before the cancel applies; nothing for zero workers; the invoice
 *   stays open; a re-chosen plan's first invoice doesn't need it.
 * - Security review M1 (an annual plan whose chosen plan equals the running one advances month by
 *   month under a pending cancel), L3 (a trial extended after the cancel ended is a trial again),
 *   L4 (the old request is forgotten when a new period starts), L5 (`plan_cancelled`).
 * - At most 4 cancel changes a company a day (MLSY5).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { runSubscriptionFor } from "@/server/billing/subscription-job";
import { cancelPlanSpec, loadPlanVersions, undoCancelSpec } from "@/server/billing/subscriptions";
import { MutationError, runMutation } from "@/server/identity/mutate";
import type { PlanVersion } from "@/lib/subscriptions/plans";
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
let versions: PlanVersion[];
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let hr: TestUser;
let companyAdmin: TestUser;
let superAdmin: TestUser;

const today = lagosToday();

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
    `select status, plan_code, cycle, chosen_plan_code, trial_ends_on::text as trial_ends_on,
            period_start::text as period_start, period_end::text as period_end,
            annual_start::text as annual_start, annual_end::text as annual_end,
            billing_anchor::text as billing_anchor, committed_workers,
            cancel_requested_at, cancel_requested_by::text as cancel_requested_by,
            cancel_effective_on::text as cancel_effective_on, cancel_applied_at,
            cancel_changes
       from public.company_subscriptions where organisation_id = $1`,
    [orgId],
  );
  return rows[0] as Record<string, unknown>;
}

async function invoices(orgId: string) {
  const { rows } = await db.query<{ id: string; kind: string; total_kobo: string; ps: string }>(
    `select id::text, kind, total_kobo::text, period_start::text as ps
       from public.subscription_invoices where organisation_id = $1 order by period_start, kind`,
    [orgId],
  );
  return rows;
}

async function addWorkers(orgId: string, n: number, prefix: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
     select $1, $2 || '-' || g || '-' || substr(md5(random()::text), 1, 6), 'Cancel', 'Worker ' || g, 'permanent', date '2025-01-06'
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

const cancelRpc = (user: TestUser, orgId: string) =>
  user.client.rpc("cancel_subscription", { p_organisation_id: orgId });
const undoRpc = (user: TestUser, orgId: string) =>
  user.client.rpc("undo_cancel_subscription", { p_organisation_id: orgId });

const ctx = (user: TestUser, role: Role, orgId: string) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: orgId,
  role,
});

async function refusedCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof MutationError) return error.code;
    return (error as { code?: string }).code;
  }
}

/** A company on a running monthly plan: the period began 10 days ago and ends in 20. */
async function monthlyCompany(label: string) {
  const org = await createTenantUser(label, `Cancel ${label} Ltd`);
  await setSub(org.orgId, {
    status: "active",
    plan_code: "operations",
    billing_anchor: addDays(today, -10),
    period_start: addDays(today, -10),
    period_end: addDays(today, 20),
    trial_started_on: addDays(today, -40),
    trial_ends_on: addDays(today, -10),
  });
  return org;
}

async function payInvoice(orgId: string, userId: string, invoiceId: string, totalKobo: string) {
  const reference = `MLSUB-T-${randomUUID().slice(0, 12)}`;
  const begun = await admin.rpc("begin_subscription_checkout", {
    p_organisation_id: orgId,
    p_invoice_id: invoiceId,
    p_payment_reference: reference,
    p_provider_env: "sandbox",
    p_created_by: userId,
  });
  expect(begun.error).toBeNull();
  const { data, error } = await admin.rpc("record_subscription_payment", {
    p_transaction_reference: `T|${randomUUID().slice(0, 10)}`,
    p_payment_reference: reference,
    p_status: "successful",
    p_amount_kobo: totalKobo as unknown as number,
    p_currency: "NGN",
    p_paid_at: new Date().toISOString(),
    p_method: "CARD",
    p_provider: "test",
    p_provider_env: "sandbox",
  });
  expect(error).toBeNull();
  expect(data![0]!.outcome).toBe("paid");
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  versions = await loadPlanVersions(admin);
  owner = await createTenantUser("cancel-owner", "Cancel Plan Ltd");
  other = await createTenantUser("cancel-other", "Other Canceller Ltd");
  finance = await createTestUser("cancel-finance");
  hr = await createTestUser("cancel-hr");
  companyAdmin = await createTestUser("cancel-admin");
  await addMember(finance, "finance", owner.orgId);
  await addMember(hr, "hr", owner.orgId);
  await addMember(companyAdmin, "admin", owner.orgId);
  // A super admin is made by an owner, through the app (CR.2).
  superAdmin = await createTestUser("cancel-sa");
  const { data: token, error } = await owner.client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: superAdmin.email,
    p_role: "super_admin",
  });
  expect(error).toBeNull();
  expect(
    (await superAdmin.client.rpc("accept_membership_invite", { p_token: token! })).error,
  ).toBeNull();
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("who may cancel", () => {
  it("is the owner only: everyone else is refused and nothing changes", async () => {
    for (const [name, user] of [
      ["finance", finance],
      ["hr", hr],
      ["admin", companyAdmin],
      ["super admin", superAdmin],
      ["another company's owner", other],
    ] as const) {
      const refused = await cancelRpc(user, owner.orgId);
      expect(refused.error?.code, name).toBe("42501");
    }
    // The secret key has no grant on it at all.
    expect(
      (await admin.rpc("cancel_subscription", { p_organisation_id: owner.orgId })).error,
    ).not.toBeNull();
    expect((await sub(owner.orgId)).cancel_requested_at).toBeNull();
  });

  it("is refused before the database for every other role in the spec", async () => {
    for (const [user, role] of [
      [finance, "finance"],
      [hr, "hr"],
      [companyAdmin, "admin"],
      [superAdmin, "super_admin"],
    ] as const) {
      expect(
        await refusedCode(() => runMutation(ctx(user, role, owner.orgId), cancelPlanSpec, {})),
        role,
      ).toBe("forbidden");
      expect(
        await refusedCode(() => runMutation(ctx(user, role, owner.orgId), undoCancelSpec, {})),
        role,
      ).toBe("forbidden");
    }
  });

  it("is never through Lira (MLSU5)", async () => {
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: owner.id, role: "authenticated" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("set local role authenticated");
      await expect(
        db.query("select public.cancel_subscription($1)", [owner.orgId]),
      ).rejects.toMatchObject({ code: "MLSU5" });
    } finally {
      await db.query("rollback");
    }
    expect((await sub(owner.orgId)).cancel_requested_at).toBeNull();
  });

  it("can't be written directly over the Data API, even by the owner", async () => {
    const { error } = await owner.client
      .from("company_subscriptions")
      .update({ cancel_requested_at: new Date().toISOString(), cancel_effective_on: today })
      .eq("organisation_id", owner.orgId);
    expect(error).not.toBeNull();
    expect((await sub(owner.orgId)).cancel_requested_at).toBeNull();
  });

  it("shows the request to the billing readers only, never to another company", async () => {
    for (const client of [hr.client, other.client]) {
      const { data } = await client
        .from("company_subscriptions")
        .select("cancel_requested_at")
        .eq("organisation_id", owner.orgId);
      expect(data).toEqual([]);
    }
    const { data } = await finance.client
      .from("company_subscriptions")
      .select("cancel_requested_at, cancel_effective_on")
      .eq("organisation_id", owner.orgId);
    expect(data).toEqual([{ cancel_requested_at: null, cancel_effective_on: null }]);
  });
});

describe("cancelling during the trial", () => {
  it("takes effect on the trial's end, audited with the owner as the actor", async () => {
    const before = (await sub(owner.orgId)).trial_ends_on as string;
    const result = await runMutation(ctx(owner, "owner", owner.orgId), cancelPlanSpec, {});
    expect(result.effectiveOn).toBe(before);
    expect(await sub(owner.orgId)).toMatchObject({
      status: "trialing",
      cancel_requested_by: owner.id,
      cancel_effective_on: before,
      cancel_applied_at: null,
      cancel_changes: 1,
    });
    const { rows } = await db.query<{ action: string; actor: string | null; after: unknown }>(
      `select action, actor_id::text as actor, after from public.audit_log
       where organisation_id = $1 and action in ('subscription.cancel_requested', 'company_subscriptions.update')
       order by at, id`,
      [owner.orgId],
    );
    expect(rows.map((r) => r.action)).toContain("subscription.cancel_requested");
    const row = rows.find((r) => r.action === "company_subscriptions.update");
    expect(row?.actor).toBe(owner.id);
    expect((row?.after as Record<string, unknown>).cancel_effective_on).toBe(before);
  });

  it("can't be cancelled twice (MLSY2)", async () => {
    expect((await cancelRpc(owner, owner.orgId)).error?.code).toBe("MLSY2");
    expect(
      await refusedCode(() => runMutation(ctx(owner, "owner", owner.orgId), cancelPlanSpec, {})),
    ).toBe("invalid");
  });

  it("holds the plan: no plan can be chosen and the trial can't end early (MLSY4)", async () => {
    const chose = await owner.client.rpc("choose_subscription_plan", {
      p_organisation_id: owner.orgId,
      p_plan_code: "operations",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    expect(chose.error?.code).toBe("MLSY4");
    await expect(
      db.query(
        "update public.company_subscriptions set trial_ends_on = trial_ends_on - 1 where organisation_id = $1",
        [owner.orgId],
      ),
    ).rejects.toMatchObject({ code: "MLSY4" });
    expect((await sub(owner.orgId)).chosen_plan_code).toBeNull();
  });

  it("follows an extension of the trial", async () => {
    const before = (await sub(owner.orgId)).trial_ends_on as string;
    const extended = await owner.client.rpc("extend_subscription_trial", {
      p_organisation_id: owner.orgId,
    });
    expect(extended.error).toBeNull();
    const after = (await sub(owner.orgId)).trial_ends_on as string;
    expect(after).toBe(addDays(before, 15));
    expect((await sub(owner.orgId)).cancel_effective_on).toBe(after);
  });

  it("can be undone, then the plan can be chosen again", async () => {
    const result = await runMutation(ctx(owner, "owner", owner.orgId), undoCancelSpec, {});
    expect(result.effectiveOn).toBe((await sub(owner.orgId)).trial_ends_on);
    expect(await sub(owner.orgId)).toMatchObject({
      cancel_requested_at: null,
      cancel_requested_by: null,
      cancel_effective_on: null,
      cancel_changes: 2,
    });
    expect((await undoRpc(owner, owner.orgId)).error?.code).toBe("MLSY3");
    const chose = await owner.client.rpc("choose_subscription_plan", {
      p_organisation_id: owner.orgId,
      p_plan_code: "operations",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    expect(chose.error).toBeNull();
  });

  it("allows at most 4 cancel changes a day (MLSY5)", async () => {
    const org = await createTenantUser("cancel-cap", "Cancel Cap Ltd");
    expect((await cancelRpc(org, org.orgId)).error).toBeNull();
    expect((await undoRpc(org, org.orgId)).error).toBeNull();
    expect((await cancelRpc(org, org.orgId)).error).toBeNull();
    expect((await undoRpc(org, org.orgId)).error).toBeNull();
    expect((await cancelRpc(org, org.orgId)).error?.code).toBe("MLSY5");
    expect((await sub(org.orgId)).cancel_requested_at).toBeNull();
  });
});

describe("what can't be cancelled", () => {
  it("a plan that ends today (MLSY6), a read-only account and a closed one (MLSY1)", async () => {
    const ends = await monthlyCompany("cancel-ends");
    await setSub(ends.orgId, { period_end: today });
    expect((await cancelRpc(ends, ends.orgId)).error?.code).toBe("MLSY6");

    const readOnly = await createTenantUser("cancel-ro", "Cancel Read Only Ltd");
    await setSub(readOnly.orgId, {
      status: "read_only",
      trial_started_on: addDays(today, -31),
      trial_ends_on: addDays(today, -1),
    });
    expect((await cancelRpc(readOnly, readOnly.orgId)).error?.code).toBe("MLSY1");

    // A closing or closed account has the status "cancelled" (the closure sets it).
    const closed = await monthlyCompany("cancel-closed");
    await setSub(closed.orgId, { status: "cancelled" });
    expect((await cancelRpc(closed, closed.orgId)).error?.code).toBe("MLSY1");
  });
});

describe("a monthly plan", () => {
  it("raises no invoice after the cancel and goes read-only when the paid period ends", async () => {
    const org = await monthlyCompany("cancel-monthly");
    const periodEnd = addDays(today, 20);
    expect((await cancelRpc(org, org.orgId)).data).toBe(periodEnd);
    expect(await sub(org.orgId)).toMatchObject({
      cancel_effective_on: periodEnd,
      status: "active",
    });

    // Before the end nothing happens: the plan runs, access stays.
    const early = await runSubscriptionFor(admin, versions, org.orgId, addDays(today, 19));
    expect(early).toMatchObject({ invoices: 0, status: "active" });
    expect(await invoices(org.orgId)).toEqual([]);

    // On the effective date: no invoice, the subscription ends, read-only.
    const ended = await runSubscriptionFor(admin, versions, org.orgId, periodEnd);
    expect(ended).toMatchObject({ invoices: 0, status: "read_only" });
    expect(await sub(org.orgId)).toMatchObject({
      status: "read_only",
      period_start: null,
      period_end: null,
      billing_anchor: null,
      cycle: "monthly",
      chosen_plan_code: null,
    });
    expect((await sub(org.orgId)).cancel_applied_at).not.toBeNull();
    // Again, and a week later: nothing new (no invoice, no email claim of a trial ending).
    for (const day of [periodEnd, addDays(periodEnd, 7)]) {
      expect(await runSubscriptionFor(admin, versions, org.orgId, day)).toMatchObject({
        invoices: 0,
        status: "read_only",
      });
    }
    expect(await invoices(org.orgId)).toEqual([]);
    const { rows: credits } = await db.query(
      "select 1 from public.subscription_credit_notes where organisation_id = $1",
      [org.orgId],
    );
    expect(credits).toEqual([]);
    // Nothing is deleted: the company, its members and its subscription row are all still here.
    const { rows: kept } = await db.query(
      `select (select count(*)::int from public.memberships where organisation_id = $1) as members`,
      [org.orgId],
    );
    expect(kept[0].members).toBeGreaterThan(0);
    // Read-only pauses new work exactly as for an unpaid account (MLSU1): adding a worker.
    await expect(addWorkers(org.orgId, 1, "RO")).rejects.toMatchObject({ code: "MLSU1" });
  });

  it("can't start a period at or after the effective date, even through the server's function", async () => {
    const org = await monthlyCompany("cancel-guard");
    const periodEnd = addDays(today, 20);
    expect((await cancelRpc(org, org.orgId)).error).toBeNull();
    const { error } = await admin.rpc("start_subscription_period", {
      p_organisation_id: org.orgId,
      p_expected_start: addDays(today, -10),
      p_anchor: addDays(today, -10),
      p_start: periodEnd,
      p_end: addDays(periodEnd, 30),
      p_plan_code: "operations",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
      p_annual_start: null as unknown as string,
      p_annual_end: null as unknown as string,
    });
    expect(error?.code).toBe("MLSY4");
    expect((await sub(org.orgId)).period_end).toBe(periodEnd);
  });

  it("is never applied early, or twice, or for another period", async () => {
    const org = await monthlyCompany("cancel-apply");
    expect((await cancelRpc(org, org.orgId)).error).toBeNull();
    const periodEnd = addDays(today, 20);
    const call = (p_today: string, p_expected_start: string) =>
      admin.rpc("apply_subscription_cancel", {
        p_organisation_id: org.orgId,
        p_expected_start,
        p_today,
      });
    expect((await call(addDays(periodEnd, -1), addDays(today, -10))).data).toBe(false);
    expect((await call(periodEnd, addDays(today, -9))).data).toBe(false);
    expect((await call(periodEnd, addDays(today, -10))).data).toBe(true);
    expect((await call(periodEnd, addDays(today, -10))).data).toBe(false);
    // Members can't call it.
    expect(
      (
        await owner.client.rpc("apply_subscription_cancel", {
          p_organisation_id: org.orgId,
          p_expected_start: today,
          p_today: today,
        })
      ).error,
    ).not.toBeNull();
  });

  it("undoing before the date restores renewal, with its invoice", async () => {
    const org = await monthlyCompany("cancel-undo");
    expect((await cancelRpc(org, org.orgId)).error).toBeNull();
    expect((await undoRpc(org, org.orgId)).error).toBeNull();
    const periodEnd = addDays(today, 20);
    const renewed = await runSubscriptionFor(admin, versions, org.orgId, periodEnd);
    expect(renewed.invoices).toBe(1);
    expect(await sub(org.orgId)).toMatchObject({
      period_start: periodEnd,
      cancel_requested_at: null,
    });
    expect((await invoices(org.orgId)).map((i) => i.ps)).toEqual([periodEnd]);
  });

  it("keeps the period an already-raised invoice paid for", async () => {
    const org = await createTenantUser("cancel-paid", "Cancel Paid Ltd");
    // The trial ended yesterday and a plan was chosen: the job raises the first invoice today.
    const chose = await org.client.rpc("choose_subscription_plan", {
      p_organisation_id: org.orgId,
      p_plan_code: "operations",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    expect(chose.error).toBeNull();
    await setSub(org.orgId, {
      trial_started_on: addDays(today, -31),
      trial_ends_on: addDays(today, -1),
      chosen_at: addDays(today, -5),
    });
    const started = await runSubscriptionFor(admin, versions, org.orgId, today);
    expect(started).toMatchObject({ invoices: 1, status: "past_due" });
    const [raised] = await invoices(org.orgId);
    // Cancelling while the invoice is still unpaid is allowed.
    const periodEnd = (await sub(org.orgId)).period_end as string;
    expect((await cancelRpc(org, org.orgId)).data).toBe(periodEnd);
    // The invoice is paid: full access, for the period it paid for.
    await payInvoice(org.orgId, org.id, raised!.id, raised!.total_kobo);
    expect(await sub(org.orgId)).toMatchObject({ status: "active", period_end: periodEnd });
    // At the end: no new invoice, the paid one stays, read-only until a plan is chosen.
    const ended = await runSubscriptionFor(admin, versions, org.orgId, periodEnd);
    expect(ended).toMatchObject({ invoices: 0, status: "read_only" });
    expect((await invoices(org.orgId)).map((i) => i.id)).toEqual([raised!.id]);
    const { rows: paid } = await db.query(
      "select 1 from public.subscription_payments where organisation_id = $1 and invoice_id = $2",
      [org.orgId, raised!.id],
    );
    expect(paid).toHaveLength(1);

    // Choosing a plan after it ended starts a new period from the day it was chosen, as after a
    // trial with no plan.
    const again = await org.client.rpc("choose_subscription_plan", {
      p_organisation_id: org.orgId,
      p_plan_code: "workforce",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    expect(again.error).toBeNull();
    const restarted = await runSubscriptionFor(admin, versions, org.orgId, periodEnd);
    expect(restarted).toMatchObject({ invoices: 1, status: "past_due" });
    expect(await sub(org.orgId)).toMatchObject({ plan_code: "workforce", period_start: today });
    expect((await invoices(org.orgId)).map((i) => i.ps)).toEqual([addDays(today, -1), today]);
    // Review L4: the ended request is forgotten once a new paid period runs.
    expect(await sub(org.orgId)).toMatchObject({
      cancel_requested_at: null,
      cancel_requested_by: null,
      cancel_effective_on: null,
      cancel_applied_at: null,
    });
    // ... so the next cancel starts clean (the new period's end, not the old request's date).
    expect((await cancelRpc(org, org.orgId)).data).toBe((await sub(org.orgId)).period_end);
  });

  it("invoices the last month's active workers before it ends (money review H1)", async () => {
    const org = await createTenantUser("cancel-final", "Cancel Final Ltd");
    const chose = await org.client.rpc("choose_subscription_plan", {
      p_organisation_id: org.orgId,
      p_plan_code: "operations",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    expect(chose.error).toBeNull();
    await setSub(org.orgId, {
      trial_started_on: addDays(today, -31),
      trial_ends_on: addDays(today, -1),
      chosen_at: addDays(today, -5),
    });
    expect(await runSubscriptionFor(admin, versions, org.orgId, today)).toMatchObject({
      invoices: 1,
    });
    const periodStart = (await sub(org.orgId)).period_start as string;
    const periodEnd = (await sub(org.orgId)).period_end as string;
    const [first] = await invoices(org.orgId);
    await payInvoice(org.orgId, org.id, first!.id, first!.total_kobo);
    // Two workers clock in during the paid month.
    const workers = await addWorkers(org.orgId, 2, "FIN");
    // Midnight starts the day in Lagos, so it is never in the future, whatever time this runs.
    for (const w of workers) await addPunch(org.orgId, w, org.id, `${today}T00:00:00+01:00`);

    expect((await cancelRpc(org, org.orgId)).data).toBe(periodEnd);
    // Before the end: nothing more.
    expect(
      await runSubscriptionFor(admin, versions, org.orgId, addDays(periodEnd, -1)),
    ).toMatchObject({ invoices: 0, status: "active" });
    // On the effective date: one final invoice (2 workers × ₦1,200, no VAT in the test setup),
    // then the subscription ends. The company is read-only and the invoice stays open.
    const ended = await runSubscriptionFor(admin, versions, org.orgId, periodEnd);
    expect(ended).toMatchObject({ invoices: 1, status: "read_only" });
    const rows = await invoices(org.orgId);
    expect(rows.map((r) => [r.kind, r.ps])).toEqual([
      ["extra_workers", periodStart],
      ["subscription", periodStart],
    ]);
    const final = rows.find((r) => r.kind === "extra_workers")!;
    expect(final.total_kobo).toBe("240000");
    const { rows: lines } = await db.query<{ kind: string; description: string }>(
      "select kind, description from public.subscription_invoice_lines where invoice_id = $1",
      [final.id],
    );
    expect(lines.map((l) => l.kind)).toEqual(["extra_workers"]);
    expect(lines[0]!.description).toContain("Active workers");
    expect(lines[0]!.description).not.toContain("committed");
    expect((await sub(org.orgId)).cancel_applied_at).not.toBeNull();
    // Idempotent: a later run makes nothing more.
    expect(
      await runSubscriptionFor(admin, versions, org.orgId, addDays(periodEnd, 1)),
    ).toMatchObject({ invoices: 0, status: "read_only" });
    expect(await invoices(org.orgId)).toHaveLength(2);
    // It is still owed: the invoice stays open, so a re-chosen plan can't skip it.
    const { rows: open } = await db.query("select private.subscription_invoice_open($1) as open", [
      final.id,
    ]);
    expect(open[0].open).toBe(true);
  });

  it("makes no empty final invoice for a company with no active workers", async () => {
    const org = await monthlyCompany("cancel-final-none");
    expect((await cancelRpc(org, org.orgId)).error).toBeNull();
    const ended = await runSubscriptionFor(admin, versions, org.orgId, addDays(today, 20));
    expect(ended).toMatchObject({ invoices: 0, status: "read_only" });
    expect(await invoices(org.orgId)).toEqual([]);
  });
});

describe("an annual plan", () => {
  it("is cancelled to the year's end; the last month's extra workers are still invoiced, nothing after", async () => {
    const org = await createTenantUser("cancel-annual", "Cancel Annual Ltd");
    const end = addDays(today, 10);
    await setSub(org.orgId, {
      status: "active",
      plan_code: "operations",
      cycle: "annual",
      committed_workers: 0,
      billing_anchor: addDays(today, -355),
      annual_start: addDays(today, -355),
      annual_end: end,
      period_start: addDays(today, -20),
      period_end: end,
      trial_started_on: addDays(today, -400),
      trial_ends_on: addDays(today, -355),
    });
    const workers = await addWorkers(org.orgId, 3, "ANN");
    for (const w of workers.slice(0, 2)) {
      await addPunch(org.orgId, w, org.id, `${addDays(today, -5)}T09:00:00+01:00`);
    }
    expect((await cancelRpc(org, org.orgId)).data).toBe(end);
    const ended = await runSubscriptionFor(admin, versions, org.orgId, end);
    expect(ended).toMatchObject({ invoices: 1, status: "read_only" });
    const rows = await invoices(org.orgId);
    // Two workers above a commitment of 0, at the plan's rate; no new year's invoice.
    expect(rows.map((r) => r.kind)).toEqual(["extra_workers"]);
    expect(rows[0]!.total_kobo).toBe("240000");
    expect(await sub(org.orgId)).toMatchObject({
      period_start: null,
      annual_start: null,
      annual_end: null,
      cycle: "monthly",
      committed_workers: null,
    });
    // The extra workers' invoice is still owed, but access is read-only whatever the days say.
    expect(await runSubscriptionFor(admin, versions, org.orgId, addDays(end, 1))).toMatchObject({
      invoices: 0,
      status: "read_only",
    });
  });

  it("carries on month by month inside the paid year while the cancel is pending", async () => {
    const org = await createTenantUser("cancel-annual-mid", "Cancel Annual Mid Ltd");
    const periodEnd = addDays(today, 10);
    const yearEnd = addDays(today, 40);
    await setSub(org.orgId, {
      status: "active",
      plan_code: "operations",
      cycle: "annual",
      committed_workers: 0,
      billing_anchor: addDays(today, -325),
      annual_start: addDays(today, -325),
      annual_end: yearEnd,
      period_start: addDays(today, -20),
      period_end: periodEnd,
      trial_started_on: addDays(today, -400),
      trial_ends_on: addDays(today, -325),
    });
    expect((await cancelRpc(org, org.orgId)).data).toBe(yearEnd);
    const stepped = await runSubscriptionFor(admin, versions, org.orgId, periodEnd);
    expect(stepped.status).toBe("active");
    expect(await sub(org.orgId)).toMatchObject({
      period_start: periodEnd,
      cancel_effective_on: yearEnd,
      cancel_applied_at: null,
    });
  });
});

describe("an annual plan whose chosen plan equals the running one (security review M1)", () => {
  it("advances month by month under a pending cancel, then ends at the year's end", async () => {
    const org = await createTenantUser("cancel-annual-same", "Cancel Annual Same Ltd");
    const periodEnd = addDays(today, 10);
    const yearEnd = addDays(today, 40);
    await setSub(org.orgId, {
      status: "active",
      plan_code: "operations",
      cycle: "annual",
      committed_workers: 0,
      billing_anchor: addDays(today, -325),
      annual_start: addDays(today, -325),
      annual_end: yearEnd,
      period_start: addDays(today, -20),
      period_end: periodEnd,
      trial_started_on: addDays(today, -400),
      trial_ends_on: addDays(today, -325),
      // The choice equals the plan running now: 9.4 clears it when the next month starts.
      chosen_plan_code: "operations",
      chosen_cycle: "annual",
      chosen_committed_workers: 0,
      chosen_at: new Date().toISOString(),
    });
    expect((await cancelRpc(org, org.orgId)).data).toBe(yearEnd);
    const stepped = await runSubscriptionFor(admin, versions, org.orgId, periodEnd);
    expect(stepped.status).toBe("active");
    expect(await sub(org.orgId)).toMatchObject({
      period_start: periodEnd,
      chosen_plan_code: null,
      cancel_effective_on: yearEnd,
      cancel_applied_at: null,
    });
    // A real choice is still refused while the cancel is pending.
    const chose = await org.client.rpc("choose_subscription_plan", {
      p_organisation_id: org.orgId,
      p_plan_code: "workforce",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    expect(chose.error?.code).toBe("MLSY4");
    // The stale-period defence: the effective date has come though the row's period is behind.
    const ended = await runSubscriptionFor(admin, versions, org.orgId, yearEnd);
    expect(ended.status).toBe("read_only");
    expect((await sub(org.orgId)).cancel_applied_at).not.toBeNull();
  });
});

describe("a trial extended after the cancel ended it (security review L3)", () => {
  it("is a trial again until its new end, then read-only", async () => {
    const org = await createTenantUser("cancel-ext", "Cancel Extended Ltd");
    const trialEnd = (await sub(org.orgId)).trial_ends_on as string;
    expect((await cancelRpc(org, org.orgId)).error).toBeNull();
    expect(await runSubscriptionFor(admin, versions, org.orgId, trialEnd)).toMatchObject({
      status: "read_only",
    });
    const mine = await org.client.rpc("my_subscription_status", { p_organisation_id: org.orgId });
    expect(mine.data?.[0]).toMatchObject({ status: "read_only", plan_cancelled: true });
    // Metalira's admin portal extends the trial (a plain update here: the cancel has ended).
    const longer = addDays(trialEnd, 10);
    await setSub(org.orgId, { trial_ends_on: longer });
    const refreshed = await admin.rpc("refresh_subscription_status", {
      p_organisation_id: org.orgId,
      p_today: trialEnd,
    });
    expect(refreshed.data).toBe("trialing");
    const after = await admin.rpc("refresh_subscription_status", {
      p_organisation_id: org.orgId,
      p_today: longer,
    });
    expect(after.data).toBe("read_only");
  });

  it("says a cancelled, running company is not 'plan cancelled'", async () => {
    const mine = await owner.client.rpc("my_subscription_status", {
      p_organisation_id: owner.orgId,
    });
    expect(mine.data?.[0]?.plan_cancelled).toBe(false);
  });
});

describe("cancelling a trial through the daily job", () => {
  it("ends at the trial's end: no first invoice even with a plan chosen, read-only, nothing deleted", async () => {
    const org = await createTenantUser("cancel-trial-job", "Cancel Trial Job Ltd");
    const chose = await org.client.rpc("choose_subscription_plan", {
      p_organisation_id: org.orgId,
      p_plan_code: "operations",
      p_cycle: "monthly",
      p_committed_workers: null as unknown as number,
    });
    expect(chose.error).toBeNull();
    const trialEnd = (await sub(org.orgId)).trial_ends_on as string;
    expect((await cancelRpc(org, org.orgId)).data).toBe(trialEnd);
    expect(
      await runSubscriptionFor(admin, versions, org.orgId, addDays(trialEnd, -1)),
    ).toMatchObject({ invoices: 0, status: "trialing" });
    expect(await runSubscriptionFor(admin, versions, org.orgId, trialEnd)).toMatchObject({
      invoices: 0,
      status: "read_only",
    });
    expect(await invoices(org.orgId)).toEqual([]);
    expect(await sub(org.orgId)).toMatchObject({ chosen_plan_code: null, period_start: null });
    expect((await sub(org.orgId)).cancel_applied_at).not.toBeNull();
    // An undo is no longer possible once it has ended; the owner chooses a plan to start again.
    expect((await undoRpc(org, org.orgId)).error?.code).toBe("MLSY3");
    expect(
      (
        await org.client.rpc("choose_subscription_plan", {
          p_organisation_id: org.orgId,
          p_plan_code: "workforce",
          p_cycle: "monthly",
          p_committed_workers: null as unknown as number,
        })
      ).error,
    ).toBeNull();
  });

  it("is cancelled with no plan chosen too: the job still ends it at the trial's end", async () => {
    const org = await createTenantUser("cancel-trial-none", "Cancel Trial None Ltd");
    const trialEnd = (await sub(org.orgId)).trial_ends_on as string;
    expect((await cancelRpc(org, org.orgId)).error).toBeNull();
    const ended = await runSubscriptionFor(admin, versions, org.orgId, trialEnd);
    expect(ended).toMatchObject({ invoices: 0, status: "read_only" });
    expect((await sub(org.orgId)).cancel_applied_at).not.toBeNull();
  });
});
