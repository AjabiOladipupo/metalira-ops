/**
 * Slice 3.6, named allowances, through the real database and the server engine:
 * - The list: owner, super admin and HR; reserved and taken names refused; nobody else.
 * - Amounts are written only with a new monthly pay rate; never edited, never added to an old one.
 * - A run reads them with the pay version (no 'items' key without any) and pays them by name.
 * - Admins and other companies don't read amounts.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import { createRunSpec } from "@/server/payroll/runs";
import type { Database } from "@/types/db";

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

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let companyAdmin: TestUser;
let workerId: string;
let plainId: string;
let night: string;

const START = "2025-01-06";

const add = (user: Client, name: string, pensionable = false, org = owner.orgId) =>
  user.rpc("add_pay_item", {
    p_organisation_id: org,
    p_name: name,
    p_pensionable: pensionable,
  });

const rate = (from: string, items?: unknown, extra: Record<string, unknown> = {}, who = workerId) =>
  hr.client.rpc("add_pay_rate", {
    p_organisation_id: owner.orgId,
    p_worker_id: who,
    p_rate: {
      pay_type: "monthly",
      basic_kobo: "6000000",
      housing_kobo: "3600000",
      transport_kobo: "2400000",
      other_allowances_kobo: "0",
      daily_rate_kobo: null,
      hourly_rate_kobo: null,
      effective_from: from,
      ...(items ? { items } : {}),
      ...extra,
    } as never,
  });

const inputRates = async (who = workerId) => {
  const { data, error } = await hr.client.rpc("payroll_run_inputs", {
    p_organisation_id: owner.orgId,
    p_period_start: "2026-12-20",
    p_worker_ids: null as never,
    p_run_id: null as never,
  });
  expect(error).toBeNull();
  const workers = (data as { workers: { worker_id: string; pay_rates: object[] }[] }).workers;
  return workers.find((w) => w.worker_id === who)!.pay_rates;
};

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("na-owner", "Allowances Org");
  other = await createTenantUser("na-other", "Allowances Other Org");
  hr = await createTestUser("na-hr");
  companyAdmin = await createTestUser("na-admin");
  await insertMembership(admin, { organisation_id: owner.orgId, user_id: hr.id, role: "hr" });
  await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: companyAdmin.id,
    role: "admin",
  });
  await giveRuleSetV1(admin, owner.orgId);
  const worker = async (first: string) => {
    const { data, error } = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: `NA-${randomUUID().slice(0, 6)}`,
        first_name: first,
        last_name: "Night",
        employment_type: "permanent",
        start_date: START,
        tax_state: "Lagos",
      } as never)
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return data.id;
  };
  workerId = await worker("Musa");
  plainId = await worker("Ibrahim");
  expect((await rate(START, undefined, {}, plainId)).error).toBeNull();
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("the list", () => {
  it("has no 'items' on a pay version before the company names one", async () => {
    expect((await inputRates(plainId))[0]).not.toHaveProperty("items");
  });

  it("is kept by owner and HR; refuses the engine's words, a second use and other people", async () => {
    const made = await add(hr.client, "  Night   allowance ");
    expect(made.error).toBeNull();
    night = made.data!;
    expect((await add(owner.client, "night ALLOWANCE")).error?.code).toBe("MLPI2");
    expect((await add(owner.client, "Basic")).error?.code).toBe("MLPI1");
    expect((await add(owner.client, "Night, extra")).error?.code).toBe("MLPI1");
    // Full-width letters and invisible characters don't get past the reserved and taken names.
    expect((await add(owner.client, "\uFF22\uFF41\uFF53\uFF49\uFF43")).error?.code).toBe("MLPI1");
    expect((await add(owner.client, "Night\u00A0allowance")).error?.code).toBe("MLPI2");
    expect((await add(owner.client, "Night\u200B allowance")).error?.code).toBe("MLPI1");
    expect((await add(companyAdmin.client, "Hazard")).error?.code).toBe("42501");
    expect((await add(other.client, "Hazard")).error?.code).toBe("42501");
    const read = await companyAdmin.client.from("pay_items").select("id");
    expect(read.data).toEqual([]);
    const update = await db
      .query("update public.pay_items set pensionable = true where id = $1", [night])
      .then(
        () => null,
        (e: { code: string }) => e.code,
      );
    expect(update).toBe("MLPI5");
  });
});

describe("amounts", () => {
  it("are saved with a new monthly pay rate and read by the run", async () => {
    const saved = await rate(START, [{ pay_item_id: night, amount_kobo: "2100000" }]);
    expect(saved.error).toBeNull();
    const rates = await inputRates();
    expect(rates.at(-1)).toMatchObject({
      items: [{ id: night, name: "Night allowance", amount_kobo: "2100000", pensionable: false }],
    });
  });

  it("can't be added to a rate that exists, edited, or read by an admin", async () => {
    const { data: rows } = await hr.client.from("pay_rate_items").select("id, pay_rate_id");
    expect(rows).toHaveLength(1);
    const direct = await hr.client.from("pay_rate_items").insert({
      organisation_id: owner.orgId,
      worker_id: workerId,
      pay_rate_id: rows![0]!.pay_rate_id,
      pay_item_id: night,
      amount_kobo: 1,
    } as never);
    expect(direct.error?.code).toBe("42501");
    const edit = await db
      .query("update public.pay_rate_items set amount_kobo = 1 where id = $1", [rows![0]!.id])
      .then(
        () => null,
        (e: { code: string }) => e.code,
      );
    expect(edit).toBe("MLPI5");
    for (const client of [companyAdmin.client, other.client]) {
      expect((await client.from("pay_rate_items").select("id")).data).toEqual([]);
    }
    const audit = await companyAdmin.client
      .from("audit_log")
      .select("id")
      .eq("entity", "pay_rate_items");
    expect(audit.data).toEqual([]);
  });

  it("is refused on daily pay, for another company's item and a retired one", async () => {
    const daily = await rate("2027-03-01", [{ pay_item_id: night, amount_kobo: "1" }], {
      pay_type: "daily",
      basic_kobo: null,
      housing_kobo: null,
      transport_kobo: null,
      other_allowances_kobo: null,
      daily_rate_kobo: "500000",
    });
    expect(daily.error?.code).toBe("MLPI4");
    const theirs = await add(other.client, "Theirs", false, other.orgId);
    expect(theirs.error).toBeNull();
    const foreign = await rate("2027-03-01", [{ pay_item_id: theirs.data!, amount_kobo: "1" }]);
    expect(foreign.error?.code).toBe("MLPI3");
    const retire = await owner.client.rpc("set_pay_item_retired", {
      p_organisation_id: owner.orgId,
      p_item_id: night,
      p_retired: true,
    });
    expect(retire.error).toBeNull();
    const late = await rate("2027-03-01", [{ pay_item_id: night, amount_kobo: "1" }]);
    expect(late.error?.code).toBe("MLPI3");
    // Already on someone's pay: still paid.
    expect((await inputRates()).at(-1)).toHaveProperty("items");
  });

  it("is paid by name on the run and in the letter; cancelling a scheduled rate takes them too", async () => {
    const hrCtx = {
      supabase: hr.client,
      userId: hr.id,
      organisationId: owner.orgId,
      role: "hr" as Role,
    };
    const { runId } = await runMutation(hrCtx, createRunSpec, { periodStart: "2026-12-20" });
    const { data: lines } = await admin
      .from("payslip_lines")
      .select("code, label, amount_kobo, pensionable")
      .eq("run_id", runId)
      .eq("code", "named_allowance");
    expect(lines).toEqual([
      {
        code: "named_allowance",
        label: "Night allowance, 20 Dec 2026 to 19 Jan 2027",
        amount_kobo: 2_100_000,
        pensionable: false,
      },
    ]);
    const letter = await db.query(
      `select details ->> 'pay' as pay
       from private.letter_details($1, array[$2::uuid], '2026-12-25'::date, 'Signer', true)`,
      [owner.orgId, workerId],
    );
    expect(letter.rows[0]?.pay).toContain("141,000");

    const meal = await add(hr.client, "Meal");
    const next = await rate("2027-06-01", [{ pay_item_id: meal.data!, amount_kobo: "100" }]);
    expect(next.error).toBeNull();
    const cancel = await hr.client.from("pay_rates").delete().eq("id", next.data!);
    expect(cancel.error).toBeNull();
    const left = await db.query("select 1 from public.pay_rate_items where pay_rate_id = $1", [
      next.data,
    ]);
    expect(left.rowCount).toBe(0);
  });

  it("refuses a role that can't write pay inside the items function too", async () => {
    const { data: fresh, error } = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: `NA-${randomUUID().slice(0, 6)}`,
        first_name: "Fresh",
        last_name: "Night",
        employment_type: "permanent",
        start_date: START,
      } as never)
      .select("id")
      .single();
    expect(error).toBeNull();
    await db.query("begin");
    try {
      const made = await db.query<{ id: string }>(
        `insert into public.pay_rates (organisation_id, worker_id, pay_type, basic_kobo,
           housing_kobo, transport_kobo, other_allowances_kobo, effective_from, created_by)
         values ($1, $2, 'monthly', 100, 0, 0, 0, '2029-01-01', $3) returning id`,
        [owner.orgId, fresh!.id, companyAdmin.id],
      );
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: companyAdmin.id, role: "authenticated" }),
      ]);
      const code = await db
        .query("select private.add_pay_rate_items($1, $2)", [
          made.rows[0]!.id,
          JSON.stringify([{ pay_item_id: night, amount_kobo: "1" }]),
        ])
        .then(
          () => null,
          (e: { code: string }) => e.code,
        );
      expect(code).toBe("42501");
    } finally {
      await db.query("rollback");
    }
  });

  it("refuses a linked HR manager adding pay, with allowances, to their own record", async () => {
    const linked = await createTestUser("na-linked");
    await insertMembership(admin, { organisation_id: owner.orgId, user_id: linked.id, role: "hr" });
    const { data, error } = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: `NA-${randomUUID().slice(0, 6)}`,
        first_name: "Own",
        last_name: "Pay",
        employment_type: "permanent",
        start_date: START,
        email: linked.email,
      } as never)
      .select("id")
      .single();
    expect(error).toBeNull();
    // A record added in the last 7 days can't be linked (MLMCB): age its insert row.
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `update public.audit_log set at = now() - interval '8 days'
       where entity = 'workers' and entity_id = $1 and action = 'workers.insert'`,
      [data!.id],
    );
    await db.query("commit");
    const started = await owner.client.rpc("start_manager_clock_link", {
      p_organisation_id: owner.orgId,
      p_worker_id: data!.id,
    });
    expect(started.error).toBeNull();
    const accepted = await linked.client.rpc("accept_manager_clock_link", {
      p_link_id: (started.data as { link_id: string }).link_id,
    });
    expect(accepted.error).toBeNull();
    const meal = await db.query<{ id: string }>(
      "select id from public.pay_items where organisation_id = $1 and name = 'Meal'",
      [owner.orgId],
    );
    const own = await linked.client.rpc("add_pay_rate", {
      p_organisation_id: owner.orgId,
      p_worker_id: data!.id,
      p_rate: {
        pay_type: "monthly",
        basic_kobo: "100",
        housing_kobo: "0",
        transport_kobo: "0",
        other_allowances_kobo: "0",
        effective_from: START,
        items: [{ pay_item_id: meal.rows[0]!.id, amount_kobo: "100" }],
      } as never,
    });
    expect(own.error?.code).toBe("MLPOW");
  });
});
