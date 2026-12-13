/**
 * Slice AP.2, the admin portal's overview and customers, against the real database (migration
 * 20261213110000_admin_overview; docs/ADMIN_PORTAL.md "What AP.2 built"):
 * - Only an admin at aal2 reads them; customers, aal1 sessions and Lira are refused.
 * - Revenue only for owner and billing admins, equal to fixtures/admin/revenue.json to the kobo
 *   (collected net of refunds, VAT and Lira packs apart, MRR with annual as a twelfth half up).
 * - The customer list and page return company-level fields only (keys pinned), the page is
 *   refused on the admin's own company (MLPAC) and each view is logged.
 * - Customers lost: a closure's reason is kept in Metalira's own copy; a reopening takes it out.
 */
import { randomInt, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import fixture from "../../fixtures/admin/revenue.json";

import {
  createTenantUser,
  createTestUser,
  liveClaims,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let db: pg.Client;
let ownerAdmin: TenantUser; // an owner admin who also owns a customer company
let billing: TestUser;
let readOnly: TestUser;
let support: TestUser;
let customer: TenantUser; // a customer company's owner, not an admin

type Level = "aal2" | "aal1";

async function as<T extends pg.QueryResultRow = Record<string, unknown>>(
  user: { id: string },
  sql: string,
  params: unknown[] = [],
  level: Level = "aal2",
  extra?: () => Promise<unknown>,
): Promise<pg.QueryResult<T>> {
  await db.query("begin");
  try {
    const claims = await liveClaims(db, {
      sub: user.id,
      role: "authenticated",
      aal: level,
      amr:
        level === "aal2"
          ? [
              { method: "totp", timestamp: 2 },
              { method: "password", timestamp: 1 },
            ]
          : [{ method: "password", timestamp: 1 }],
    });
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    if (extra) await extra();
    await db.query("set local role authenticated");
    const result = await db.query<T>(sql, params);
    await db.query("commit");
    return result;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function makeAdmin(userId: string, role: string): Promise<void> {
  await db.query(
    "insert into private.platform_admins (user_id, role, since) values ($1, $2, now() - interval '1 minute')",
    [userId, role],
  );
}

type Overview = {
  today: string;
  statuses: Record<string, number>;
  signups_by_month: { month: string; count: number }[];
  lost_by_month: { month: string; count: number; reasons: Record<string, number> }[];
  lira_by_month: { month: string; manager: number; supervisor: number; worker: number }[];
  revenue: null | {
    to_date: Record<string, string>;
    months: Record<string, string>[];
    mrr: { total: string; companies: number; by_plan: Record<string, string> };
    mrr_by_month: { month: string; mrr: string }[];
    sandbox: { payments: number; total: string };
  };
};

async function overview(user: { id: string }): Promise<Overview> {
  const { rows } = await as<{ o: Overview }>(user, "select public.platform_admin_overview() as o");
  return rows[0]!.o;
}

const big = (v: string | undefined) => BigInt(v ?? "0");

function monthStart(today: string, monthsAgo: number): string {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const index = y * 12 + (m - 1) - monthsAgo;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}-01`;
}

function day(monthIso: string, d: number): string {
  return `${monthIso.slice(0, 8)}${String(d).padStart(2, "0")}`;
}

beforeAll(async () => {
  db = await pgClient();
  ownerAdmin = await createTenantUser("ap2-owner", `AP2 Admin Own Co ${randomUUID().slice(0, 6)}`);
  billing = await createTestUser("ap2-billing");
  readOnly = await createTestUser("ap2-readonly");
  support = await createTestUser("ap2-support");
  customer = await createTenantUser("ap2-customer", `AP2 Customer Co ${randomUUID().slice(0, 6)}`);
  await makeAdmin(ownerAdmin.id, "owner");
  await makeAdmin(billing.id, "billing");
  await makeAdmin(readOnly.id, "read_only");
  await makeAdmin(support.id, "support");
});

afterAll(async () => {
  if (db) {
    await db.query(
      `update private.platform_admins set removed_at = now(), removed_reason = 'removed'
       where removed_at is null and user_id = any($1::uuid[])`,
      [[ownerAdmin?.id, billing?.id, readOnly?.id, support?.id].filter(Boolean)],
    );
    await db.end();
  }
});

describe("who reads", () => {
  it("a customer, an aal1 admin session and Lira are refused", async () => {
    for (const sql of [
      "select public.platform_admin_overview()",
      "select * from public.platform_admin_customers()",
      `select public.platform_admin_customer('${customer.orgId}')`,
    ]) {
      await expect(as(customer, sql)).rejects.toMatchObject({ code: "MLPA1" });
      await expect(as(readOnly, sql, [], "aal1")).rejects.toMatchObject({ code: "MLPA1" });
      await expect(
        as(readOnly, sql, [], "aal2", () =>
          db.query("select set_config('metalira.audit_channel', 'lira', true)"),
        ),
      ).rejects.toMatchObject({ code: "MLPA0" });
    }
  });

  it("anon executes none of them, and the helpers are closed to signed-in users", async () => {
    const { rows } = await db.query<{ f: string; anon: boolean; auth: boolean }>(
      `select p.oid::regprocedure::text as f,
         has_function_privilege('anon', p.oid, 'execute') as anon,
         has_function_privilege('authenticated', p.oid, 'execute') as auth
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private')
         and p.proname in ('platform_admin_overview', 'platform_admin_customers',
           'platform_admin_customer', 'platform_admin_revenue', 'platform_admin_money',
           'platform_admin_companies', 'platform_admin_kobo', 'platform_admin_monthly_kobo')`,
    );
    expect(rows.length).toBe(11);
    expect(rows.filter((r) => r.anon)).toEqual([]);
    expect(
      rows
        .filter((r) => r.auth)
        .map((r) => r.f)
        .sort(),
    ).toEqual(
      [
        "private.platform_admin_customer(uuid)",
        "private.platform_admin_customers(text,text,text,text,integer,text,uuid)",
        "private.platform_admin_overview()",
        "platform_admin_customer(uuid)",
        "platform_admin_customers(text,text,text,text,integer,text,uuid)",
        "platform_admin_overview()",
      ].sort(),
    );
  });

  it("read only and support admins get no revenue; owner and billing do", async () => {
    expect((await overview(readOnly)).revenue).toBeNull();
    expect((await overview(support)).revenue).toBeNull();
    expect((await overview(billing)).revenue).not.toBeNull();
    expect((await overview(ownerAdmin)).revenue).not.toBeNull();
  });
});

describe("revenue equals the fixture to the kobo", () => {
  it("collected, by month, VAT and packs apart, MRR and sandbox", async () => {
    const before = await overview(billing);
    const today = before.today;
    const companies: Record<string, string> = {};
    for (const key of ["co1", "co2", "co3"]) {
      const t = await createTenantUser(
        `ap2-rev-${key}`,
        `AP2 Revenue ${key} ${randomUUID().slice(0, 6)}`,
      );
      companies[key] = t.orgId;
    }
    const thisMonth = monthStart(today, 0);
    const lastMonth = monthStart(today, 1);
    const periods: Record<string, [string, string]> = {};
    {
      const { rows } = await db.query<Record<string, string>>(
        `select ($1::date - 5)::text as m_start, (($1::date - 5) + interval '1 month')::date::text as m_end,
           $2::text as a_start, ($2::date + interval '12 months')::date::text as a_end,
           $1::text as today`,
        [today, lastMonth],
      );
      const r = rows[0]!;
      periods.running_monthly = [r.m_start!, r.m_end!];
      periods.running_annual = [r.a_start!, r.a_end!];
      for (const [name, ago] of [
        ["two_months_ago", 2],
        ["three_months_ago", 3],
        ["four_months_ago", 4],
      ] as const) {
        periods[name] = [monthStart(today, ago), monthStart(today, ago - 1)];
      }
      // A pack's period is the month paid in.
      periods.pack = [thisMonth, monthStart(today, -1)];
    }
    const payDate = (ago: number) => (ago === 0 ? today : day(monthStart(today, ago), 15));

    await db.query("begin");
    try {
      for (const inv of fixture.invoices) {
        const net = BigInt(inv.net);
        const vat = (net * 750n + 5000n) / 10000n;
        const number = `MLS-${randomInt(100_000_000, 999_999_999)}`;
        const [start, end] = periods[inv.period]!;
        const orgId = companies[inv.company]!;
        const credited = "credited" in inv;
        await db.query(
          `insert into public.subscription_invoices (
             organisation_id, number, kind, plan_code, plan_version_id, cycle, period_start,
             period_end, issue_date, due_date, subtotal_kobo, discount_bps, discount_kobo, net_kobo,
             vat_rate_bps, vat_kobo, total_kobo, seller_vat_registered, buyer_name, provider_env, credited
           ) values ($1, $2, $3, $4,
             (select id from public.subscription_plans where code = $4 order by effective_from limit 1),
             $5, $6, $7, $6, $6, $8, 0, 0, $8, 750, $9, $10, true, 'Fixture buyer', $11, $12)`,
          [
            orgId,
            number,
            inv.kind,
            inv.plan,
            inv.cycle,
            start,
            end,
            net.toString(),
            vat.toString(),
            (net + vat).toString(),
            inv.env,
            credited,
          ],
        );
        if ("paid" in inv) {
          // invoice_kind left out: the ledger's trigger fills it from the invoice.
          await db.query(
            `insert into private.metalira_sales_ledger (entry_kind, document_number, invoice_number,
               buyer_organisation_id, buyer_name, on_date, net_kobo, vat_kobo, total_kobo,
               transaction_reference, provider_env)
             values ('payment', $1, $2, $3, 'Fixture buyer', $4, $5, $6, $7, $8, $9)`,
            [
              `MLR-${randomInt(100_000_000, 999_999_999)}`,
              number,
              orgId,
              payDate(inv.paid!),
              net.toString(),
              vat.toString(),
              (net + vat).toString(),
              `fx-${randomUUID()}`,
              inv.env,
            ],
          );
        }
        if (credited) {
          await db.query(
            `insert into private.metalira_sales_ledger (entry_kind, document_number, invoice_number,
               buyer_organisation_id, buyer_name, on_date, net_kobo, vat_kobo, total_kobo, provider_env)
             values ('credit_note', $1, $2, $3, 'Fixture buyer', $4, $5, $6, $7, $8)`,
            [
              `MLC-${randomInt(100_000_000, 999_999_999)}`,
              number,
              orgId,
              payDate(inv.credited!),
              (-net).toString(),
              (-vat).toString(),
              (-(net + vat)).toString(),
              inv.env,
            ],
          );
        }
      }
      for (const key of fixture.running) {
        await db.query(
          `update public.company_subscriptions set status = 'active', billing_anchor = $2::date,
             period_start = $2::date, period_end = ($2::date + interval '1 month')::date
           where organisation_id = $1`,
          [companies[key], thisMonth],
        );
      }
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }

    const kinds = await db.query<{ kind: string | null }>(
      `select l.invoice_kind as kind from private.metalira_sales_ledger l
       where l.buyer_organisation_id = $1 and l.entry_kind = 'payment' order by l.net_kobo`,
      [companies.co1],
    );
    expect(kinds.rows.map((r) => r.kind)).toEqual(["lira_pack", "subscription"]);

    const after = await overview(billing);
    const b = before.revenue!;
    const a = after.revenue!;
    const e = fixture.expected;
    for (const k of ["net", "vat", "total", "subscriptions_net", "packs_net"] as const) {
      expect(big(a.to_date[k]) - big(b.to_date[k])).toBe(BigInt(e.to_date[k]));
    }
    for (const [ago, want] of Object.entries(e.months)) {
      const month = monthStart(today, Number(ago));
      const am = a.months.find((m) => m.month === month)!;
      const bm = b.months.find((m) => m.month === month)!;
      for (const k of ["net", "vat", "subscriptions_net", "packs_net"] as const) {
        expect(big(am[k]) - big(bm[k]), `${month} ${k}`).toBe(BigInt(want[k]));
      }
    }
    expect(a.months).toHaveLength(12);
    expect(big(a.mrr.total) - big(b.mrr.total)).toBe(BigInt(e.mrr.total));
    expect(a.mrr.companies - b.mrr.companies).toBe(e.mrr.companies);
    for (const plan of ["workforce", "complete", "operations", "services"] as const) {
      expect(big(a.mrr.by_plan[plan]) - big(b.mrr.by_plan[plan]), plan).toBe(BigInt(e.mrr[plan]));
    }
    expect(a.mrr_by_month.at(-1)!.mrr).toBe(a.mrr.total);
    expect(a.sandbox.payments - b.sandbox.payments).toBe(e.sandbox.payments);
    expect(big(a.sandbox.total) - big(b.sandbox.total)).toBe(BigInt(e.sandbox.total));
  });

  it("MRR: annual counted as a twelfth, half up per invoice", async () => {
    const { rows } = await db.query<{ a: string; b: string; c: string; d: string }>(
      `select private.platform_admin_monthly_kobo('annual', 12000005)::text as a,
              private.platform_admin_monthly_kobo('annual', 12000006)::text as b,
              private.platform_admin_monthly_kobo('annual', 11)::text as c,
              private.platform_admin_monthly_kobo('monthly', 12000005)::text as d`,
    );
    expect(rows[0]).toEqual({ a: "1000000", b: "1000001", c: "1", d: "12000005" });
  });
});

describe("customers", () => {
  const LIST_KEYS = [
    "active_workers",
    "business_type",
    "chosen_plan_code",
    "clock_ins_7",
    "clock_ins_prev_28",
    "closing",
    "created_at",
    "cycle",
    "invoices_posted_30",
    "is_mine",
    "last_clock_in_at",
    "last_sign_in_at",
    "manager_actions_7",
    "manager_actions_prev_28",
    "managers",
    "managers_signed_in_30",
    "managers_signed_in_7",
    "name",
    "organisation_id",
    "owners",
    "payroll_runs_30",
    "period_end",
    "plan_code",
    "status",
    "today",
    "trial_ends_on",
  ];

  it("the list finds a company by name, with company-level fields only", async () => {
    const { rows: nameRows } = await db.query<{ name: string }>(
      "select name from public.organisations where id = $1",
      [customer.orgId],
    );
    const { rows } = await as<Record<string, unknown>>(
      readOnly,
      "select * from public.platform_admin_customers(p_search => $1)",
      [nameRows[0]!.name],
    );
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual(LIST_KEYS);
    expect(rows[0]).toMatchObject({
      organisation_id: customer.orgId,
      owners: 1,
      managers: 1,
      status: "trialing",
      is_mine: false,
    });
    const mine = await as<{ is_mine: boolean }>(
      ownerAdmin,
      "select is_mine from public.platform_admin_customers(p_search => 'AP2 Admin Own Co')",
    );
    expect(mine.rows.some((r) => r.is_mine)).toBe(true);
  });

  it("filters are checked", async () => {
    await expect(
      as(readOnly, "select * from public.platform_admin_customers(p_status => 'banned')"),
    ).rejects.toMatchObject({ code: "22023" });
    const { rows } = await as<{ status: string }>(
      readOnly,
      "select status from public.platform_admin_customers(p_status => 'trialing', p_limit => 500)",
    );
    expect(rows.every((r) => r.status === "trialing")).toBe(true);
  });

  it("the page: company details, the owner's contact, counts; nothing about other people", async () => {
    const { rows } = await as<{ c: Record<string, unknown> }>(
      readOnly,
      "select public.platform_admin_customer($1) as c",
      [customer.orgId],
    );
    const c = rows[0]!.c;
    expect(Object.keys(c).sort()).toEqual(
      [
        "amounts_shown",
        "business_type",
        "client_invoices",
        "closure",
        "counts",
        "created_at",
        "expected_workers",
        "head_office_state",
        "industry",
        "lira",
        "modules",
        "name",
        "organisation_id",
        "owners",
        "payroll_runs",
        "setup_completed_at",
        "subscription",
        "subscription_credit_notes",
        "subscription_invoices",
        "today",
      ].sort(),
    );
    expect(Object.keys(c.counts as object).sort()).toEqual(
      [
        "active_workers",
        "clock_ins_7",
        "ended_workers",
        "last_clock_in_at",
        "last_manager_action_at",
        "last_sign_in_at",
        "managers",
        "managers_signed_in_30",
        "managers_signed_in_7",
        "sites",
      ].sort(),
    );
    expect(c.owners).toEqual([expect.objectContaining({ email: customer.email.toLowerCase() })]);
    for (const o of c.owners as Record<string, unknown>[]) {
      expect(Object.keys(o).sort()).toEqual(["email", "name", "since"]);
    }
    expect(c.amounts_shown).toBe(false);
    const log = await db.query<{ action: string; actor_user_id: string }>(
      `select action, actor_user_id from private.platform_admin_actions
       where subject_organisation_id = $1 order by id desc limit 1`,
      [customer.orgId],
    );
    expect(log.rows[0]).toEqual({ action: "customer.viewed", actor_user_id: readOnly.id });
  });

  it("amounts on the page only for owner and billing admins", async () => {
    const { rows } = await as<{ c: { amounts_shown: boolean } }>(
      billing,
      "select public.platform_admin_customer($1) as c",
      [customer.orgId],
    );
    expect(rows[0]!.c.amounts_shown).toBe(true);
  });

  it("refuses the admin's own company (MLPAC) and an unknown id (MLPAI)", async () => {
    await expect(
      as(ownerAdmin, "select public.platform_admin_customer($1)", [ownerAdmin.orgId]),
    ).rejects.toMatchObject({ code: "MLPAC" });
    await expect(
      as(ownerAdmin, "select public.platform_admin_customer($1)", [randomUUID()]),
    ).rejects.toMatchObject({ code: "MLPAI" });
  });
});

describe("customers lost, with a reason", () => {
  it("a closure counts in its month with its reason; reopening takes it out", async () => {
    const before = await overview(readOnly);
    const leaving = await createTenantUser(
      "ap2-leaving",
      `AP2 Leaving ${randomUUID().slice(0, 6)}`,
    );
    const today = before.today;
    const { rows } = await db.query<{ id: string }>(
      `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on, reason)
       values ($1, $2, $3::date, ($3::date + interval '3 months')::date, 'too_expensive') returning id`,
      [leaving.orgId, leaving.id, today],
    );
    const month = monthStart(today, 0);
    const lostNow = (o: Overview) => o.lost_by_month.find((m) => m.month === month)!;
    const after = await overview(readOnly);
    expect(lostNow(after).count - lostNow(before).count).toBe(1);
    expect(
      (lostNow(after).reasons.too_expensive ?? 0) - (lostNow(before).reasons.too_expensive ?? 0),
    ).toBe(1);
    expect(after.statuses.closing! - before.statuses.closing!).toBe(1);

    await expect(
      db.query("update public.company_closures set reason = 'other' where id = $1", [rows[0]!.id]),
    ).rejects.toMatchObject({ code: "MLCL6" });
    await expect(
      db.query("delete from private.company_departures where closure_id = $1", [rows[0]!.id]),
    ).rejects.toMatchObject({ code: "MLCL6" });

    await db.query(
      "update public.company_closures set cancelled_by = $2, cancelled_at = now() where id = $1",
      [rows[0]!.id, leaving.id],
    );
    const reopened = await overview(readOnly);
    expect(lostNow(reopened).count).toBe(lostNow(before).count);
  });

  it("a reason must be on the list", async () => {
    const other = await createTenantUser("ap2-badreason", `AP2 Bad ${randomUUID().slice(0, 6)}`);
    await expect(
      db.query(
        `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on, reason)
         values ($1, $2, current_date, (current_date + interval '3 months')::date, 'angry')`,
        [other.orgId, other.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});
