/**
 * Slice 4.4b (docs/PHASE_12_WAVE_4.md "4.4b"): the money reports give each person the totals their
 * own screens give, to the kobo, and nothing to anyone who can't see those screens.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { accessFromRole, type Access } from "@/lib/access";
import { ALL_MODULES_ON } from "@/lib/modules";
import { plainSay } from "@/lib/words";
import { buildPayDashboard } from "@/lib/payroll/dashboard";
import {
  DEFAULT_REPORT_FILTERS,
  reportSource,
  type ReportSourceId,
  type ReportTable,
} from "@/lib/reports/builder";
import { postCreditNoteSpec } from "@/server/business/collections/credit-notes";
import { confirmPaymentSpec, matchStatementCredits } from "@/server/business/collections/payments";
import { recordHandSpec } from "@/server/business/collections/hand-payments";
import { listInvoices } from "@/server/business/invoicing/invoices-data";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { runMutation } from "@/server/identity/mutate";
import { loadPayDashboard } from "@/server/payroll/dashboard-data";
import { listAllRuns } from "@/server/payroll/run-data";
import { loadExpenseClaims } from "@/server/people/expenses";
import { reportSourcesFor } from "@/server/reports/builder-access";
import { loadReport } from "@/server/reports/builder-data";
import { loadCostLines, reverseCostSpec } from "@/server/revenue/costs";

import { fixtureBytes, recordImport } from "./helpers/statements";
import { seedGoldenUnbilled } from "./helpers/unbilled";
import { noError } from "./helpers/no-error";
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

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let finance: TestUser;
let hr: TestUser;
let ops: TestUser;
let companyAdmin: TestUser;
let today: string;
let runId: string;

async function member(role: "finance" | "hr" | "ops_manager" | "admin") {
  const user = await createTestUser(`rm-${role}`);
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role,
  });
  noError(error, "joined");
  return user;
}

const YEAR = { period: "custom" as const, from: "2026-01-01", to: "2026-12-31" };

async function report(
  client: Client,
  access: Access,
  source: ReportSourceId,
  dates: { period: "custom"; from: string; to: string } = YEAR,
): Promise<ReportTable> {
  return loadReport(
    { supabase: client, organisationId: owner.orgId, access, today, say: plainSay },
    {
      source,
      columns: reportSource(source)!.columns.map((c) => c.id),
      filters: { ...DEFAULT_REPORT_FILTERS, ...dates },
      addUp: false,
    },
  );
}

const total = (table: ReportTable, id: string): bigint => {
  const at = table.columns.findIndex((c) => c.id === id);
  return table.rows.reduce((sum, row) => sum + (row[at] as bigint), 0n);
};

/** Rows written as their tables store them, without the workflow behind each one. */
async function raw(sql: string, params: unknown[]) {
  await db.query("set session_replication_role = replica");
  try {
    return await db.query(sql, params);
  } finally {
    await db.query("set session_replication_role = origin");
  }
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("rm-owner", "Money Reports Org");
  finance = await member("finance");
  hr = await member("hr");
  ops = await member("ops_manager");
  companyAdmin = await member("admin");
  const seeded = await seedSubmittedRun(admin, owner, { count: 2 });
  runId = seeded.runId;
  today = (await db.query<{ d: string }>("select private.org_today($1)::text as d", [owner.orgId]))
    .rows[0]!.d;
  const category = (
    await raw(
      `insert into public.cost_categories (organisation_id, name, kind)
       values ($1, 'Repairs', 'direct') returning id`,
      [owner.orgId],
    )
  ).rows[0].id as string;
  await raw(
    `insert into public.cost_entries (organisation_id, category_id, amount_kobo, entry_date,
       schedule, start_month, spread_months, tag_kind, description, created_by)
     values ($1, $2, 3000001, '2026-10-14', 'one_off', '2026-10-01', null, 'overhead', 'Radio', gen_random_uuid()),
            ($1, $2, 1000000, '2026-09-02', 'spread', '2026-09-01', 3, 'overhead', 'Uniforms', gen_random_uuid())`,
    [owner.orgId, category],
  );
  noError(
    (
      await owner.client.rpc("set_expense_settings", {
        p_organisation_id: owner.orgId,
        p_enabled: true,
        p_finance_limit_kobo: 5_000_000,
      })
    ).error,
    "claims on",
  );
  for (const [i, amount] of ["250001", "99999"].entries()) {
    const login = await createTestUser(`rm-worker-${i}`);
    const joined = await admin.from("memberships").insert({
      organisation_id: owner.orgId,
      user_id: login.id,
      role: "worker",
      worker_id: seeded.workers[i]!.workerId,
    });
    noError(joined.error, "worker login");
    const receipt = randomUUID();
    await db.query(
      `insert into storage.objects (bucket_id, name, metadata)
       values ('expense-receipts', $1, '{"size": 100, "mimetype": "image/jpeg"}'::jsonb)`,
      [`${owner.orgId}/${receipt}.jpg`],
    );
    const sent = await admin.rpc("submit_expense_claim", {
      p_actor: login.id,
      p_organisation_id: owner.orgId,
      p_category: "transport",
      p_amount_kobo: amount,
      p_spent_on: today,
      p_note: "Bus to the Apapa site",
      p_receipt_id: receipt,
      p_mime_type: "image/jpeg",
      p_size_bytes: 100,
      p_sha256: randomBytes(32).toString("hex"),
    });
    noError(sent.error, "claim sent");
    if (i === 1) {
      const { id } = sent.data as { id: string };
      const refused = await owner.client.rpc("decide_expense_claim", {
        p_organisation_id: owner.orgId,
        p_claim_id: id,
        p_step: "manager",
        p_approve: false,
        p_reason: "Not a work trip",
      });
      noError(refused.error, "claim refused");
    }
  }
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("money reports equal their screens", () => {
  it("claims: the claims page's rows, and only those", async () => {
    for (const [user, role] of [
      [owner, "owner"],
      [finance, "finance"],
      [hr, "hr"],
      [ops, "ops_manager"],
      [companyAdmin, "admin"],
    ] as const) {
      // All three lists of the claims page: one claim waits, one was rejected.
      let want = 0n;
      for (const group of ["waiting", "approved", "closed"] as const) {
        const screen = await loadExpenseClaims(user.client, owner.orgId, { group, page: 1 });
        for (const c of screen.rows) want += BigInt(c.amountKobo);
      }
      const table = await report(user.client, accessFromRole(role), "claims", {
        period: "custom",
        from: today,
        to: today,
      });
      expect(total(table, "amount"), role).toBe(want);
      if (want > 0n) {
        // Rejected money never adds up with the rest.
        const summed = await loadReport(
          {
            supabase: user.client,
            organisationId: owner.orgId,
            access: accessFromRole(role),
            today,
            say: plainSay,
          },
          {
            source: "claims",
            columns: ["amount"],
            filters: { ...DEFAULT_REPORT_FILTERS, period: "custom", from: today, to: today },
            addUp: true,
          },
        );
        expect(summed.rows.map((r) => r[1])).toContain(99999n);
        expect(summed.rows).toHaveLength(2);
      }
      // The ops manager and admin manage nobody here, so they see no claim on either.
      expect(want, role).toBe(role === "ops_manager" || role === "admin" ? 0n : 350000n);
    }
  });

  it("costs: the month's lines of the Costs page", async () => {
    const radio = (
      await db.query<{ id: string }>(
        "select id from public.cost_entries where organisation_id = $1 and description = 'Radio'",
        [owner.orgId],
      )
    ).rows[0]!.id;
    await runMutation(
      { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
      reverseCostSpec,
      { entryId: radio, reason: "Logged twice" },
    );
    for (const [user, role] of [
      [owner, "owner"],
      [finance, "finance"],
      [ops, "ops_manager"],
      [companyAdmin, "admin"],
    ] as const) {
      const october = { period: "custom" as const, from: "2026-10-01", to: "2026-10-31" };
      const { lines } = await loadCostLines(user.client, owner.orgId, {
        from: "2026-10-01",
        to: "2026-10-01",
      });
      const want = lines.reduce((s, l) => s + l.amountKobo, 0n);
      // The reversed cost nets to nothing: only October's share of the spread one is left.
      expect(want).toBeLessThan(1000000n);
      const table = await report(user.client, accessFromRole(role), "costs", october);
      expect(table.rows).toHaveLength(3);
      expect(total(table, "amount")).toBe(want);
    }
    await expect(
      report(finance.client, accessFromRole("finance"), "costs", {
        period: "custom",
        from: "2026-01-15",
        to: "2027-01-10",
      }),
    ).rejects.toThrow("12 months or fewer");
  });

  it("pay: nothing until released, then the run's totals and Pay staff's", async () => {
    const access = accessFromRole("finance");
    expect((await report(finance.client, access, "pay")).rows).toEqual([]);
    await approveRun(admin, owner.orgId, runId, finance);
    await releaseThroughBankFile(admin, owner, runId, finance);

    for (const [user, role] of [
      [owner, "owner"],
      [finance, "finance"],
      [hr, "hr"],
    ] as const) {
      const runs = await listAllRuns(user.client, owner.orgId);
      const month = `${runs[0]!.periodEnd.slice(0, 7)}-01`;
      const data = await loadPayDashboard(user.client, owner.orgId, runs, month);
      const board = buildPayDashboard({ runs, ...data, month, department: null });
      const table = await report(user.client, accessFromRole(role), "pay");
      expect(table.rows).toHaveLength(2);
      expect(total(table, "gross")).toBe(board.month.amounts.gross);
      expect(total(table, "net")).toBe(board.month.amounts.net);
      expect(total(table, "paye")).toBe(runs[0]!.totals.payeKobo);
      expect(total(table, "pension_employee")).toBe(runs[0]!.totals.pensionEmployeeKobo);
      expect(total(table, "employer_cost")).toBe(runs[0]!.totals.employerCostKobo);
    }
    for (const [user, role] of [
      [ops, "ops_manager"],
      [companyAdmin, "admin"],
    ] as const) {
      const offered = reportSourcesFor(accessFromRole(role), ALL_MODULES_ON).map((s) => s.id);
      expect(offered).not.toContain("pay");
      // Even asked directly, row-level security gives no run.
      expect((await report(user.client, accessFromRole(role), "pay")).rows).toEqual([]);
    }
  });

  it("invoices: the list's totals and outstanding", async () => {
    const billing = await createTenantUser("rm-billing", "Money Reports Billing");
    const seed = await seedGoldenUnbilled(billing.orgId, { forPosting: { ownerId: billing.id } });
    const ctx = {
      supabase: billing.client,
      userId: billing.id,
      organisationId: billing.orgId,
      role: "owner" as const,
    };
    await runMutation(ctx, createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: `${seed.coastline.clientId},${seed.marina.clientId}`,
    });
    const issued = (
      await db.query<{ d: string }>("select private.org_today($1)::text as d", [billing.orgId])
    ).rows[0]!.d;
    const post = async (contractId: string) => {
      const draft = (
        await db.query<{ id: string; sha: string }>(
          `select id::text, inputs_sha256 as sha from public.invoices
           where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'`,
          [billing.orgId, contractId],
        )
      ).rows[0]!;
      await runMutation(ctx, postInvoiceSpec, {
        invoiceId: draft.id,
        expectedSha: draft.sha,
        issueDate: issued,
      });
      return draft.id;
    };
    // One invoice is paid by hand, the other by a bank statement line and then credited.
    const byHand = await post(seed.coastline.contractId);
    const banked = await post(seed.marina.contractId);
    const read = async () => {
      const list = await listInvoices(billing.client, billing.orgId, {
        filter: "posted",
        today: issued,
      });
      const table = await loadReport(
        {
          supabase: billing.client,
          organisationId: billing.orgId,
          access: accessFromRole("owner"),
          today: issued,
          say: plainSay,
        },
        {
          source: "invoices",
          columns: reportSource("invoices")!.columns.map((c) => c.id),
          filters: { ...DEFAULT_REPORT_FILTERS, period: "this_month" },
          addUp: false,
        },
      );
      expect(table.rows).toHaveLength(2);
      expect(total(table, "total")).toBe(list.reduce((a, r) => a + r.totalKobo, 0n));
      expect(total(table, "outstanding")).toBe(list.reduce((a, r) => a + r.outstandingKobo, 0n));
      // The columns reconcile: what isn't paid, withheld or credited is still owed.
      expect(total(table, "outstanding")).toBe(
        total(table, "total") -
          total(table, "paid") -
          total(table, "wht") -
          total(table, "vat_withheld") -
          total(table, "credited") +
          total(table, "released"),
      );
      return { table, row: (id: string) => list.find((r) => r.id === id)! };
    };
    await runMutation(ctx, recordHandSpec, {
      method: "transfer",
      paidOn: issued,
      owes: `${byHand}:${(await read()).row(byHand).outstandingKobo}`,
      invoice1: byHand,
      amount1: "100000",
      wht1: "1000",
    });
    const account = (
      await db.query<{ id: string }>(
        `select id::text from public.organisation_bank_accounts
         where organisation_id = $1 and status = 'active' limit 1`,
        [billing.orgId],
      )
    ).rows[0]!.id;
    const made = await recordImport(
      admin,
      billing.orgId,
      account,
      billing.id,
      fixtureBytes("generic-october-2026.csv"),
    );
    noError(made.error, "statement");
    await matchStatementCredits(billing.client, billing.orgId, made.importId);
    const line = (
      await db.query<{ id: string }>(
        `select id::text from public.bank_statement_lines
         where organisation_id = $1 and narration = 'MARINA HOLDINGS PART PYMT INV0413'`,
        [billing.orgId],
      )
    ).rows[0]!.id;
    await runMutation(ctx, confirmPaymentSpec, {
      lineId: line,
      invoice1: banked,
      amount1: "200,000",
    });
    const part = await read();
    expect(total(part.table, "paid")).toBe(30_000_000n);
    expect(total(part.table, "wht")).toBe(100_000n);
    expect(part.table.rows.flat()).toContain("By hand, not seen yet");

    const lines = (
      await db.query<{ id: string }>(
        "select id::text from public.invoice_lines where invoice_id = $1",
        [banked],
      )
    ).rows;
    const credited = part.row(banked);
    await runMutation(ctx, postCreditNoteSpec, {
      invoiceId: banked,
      reason: "Billed to the wrong month",
      ...Object.fromEntries(lines.map((l) => [`line_${l.id}`, "on"])),
      expectedTotal: credited.totalKobo.toString(),
      expectedOutstanding: credited.outstandingKobo.toString(),
    });
    const after = await read();
    expect(total(after.table, "credited")).toBe(credited.totalKobo);
    expect(total(after.table, "released")).toBe(20_000_000n);
    expect(after.row(banked).outstandingKobo).toBe(0n);
  });

  it("lets a role showing only Invoices keep a money layout", async () => {
    const made = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "Billing only",
      p_packs: ["finance"],
      p_areas: ["invoices"],
    });
    noError(made.error, "role");
    const user = await createTestUser("rm-billing-only");
    const invite = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: user.email,
      p_role: "custom",
      p_custom_role_id: made.data!,
    });
    noError(invite.error, "invite");
    noError(
      (await user.client.rpc("accept_membership_invite", { p_token: invite.data! })).error,
      "joined",
    );
    const saved = await user.client.from("saved_reports").insert({
      organisation_id: owner.orgId,
      name: "Unpaid invoices",
      source: "invoices",
      columns: ["number", "outstanding"],
    });
    noError(saved.error, "saved");
    for (const source of ["claims", "costs", "pay"]) {
      const kept = await owner.client.from("saved_reports").insert({
        organisation_id: owner.orgId,
        name: `Money ${source}`,
        source,
        columns: ["month"],
        filters: { period: "this_year", status: "paid_outside" },
      });
      noError(kept.error, source);
    }
  });
});
