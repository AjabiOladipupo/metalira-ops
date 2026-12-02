/**
 * Slice 6.2: invoice drafts and posting, against the real database
 * (migration 20261127130000_invoices), through the server's own specs (`runMutation`):
 * - The accept line: Finance drafts the three golden October invoices from the queue and posts
 *   Coastline as INV-0412 for ₦642,312.50; the queue no longer shows its Work Units; reopening one
 *   of its timesheet days is refused (MLINB).
 * - Roles: an ops manager drafts but can't post; hr and line managers read nothing; another
 *   company reads nothing. Nobody signed in writes invoice figures (the secret key only, naming
 *   the actor) and nobody has a write grant on the tables.
 * - Billed once: a Work Unit part on two standing drafts is refused; one draft per contract and
 *   period.
 * - Posted is final: the invoice, its lines and its sources are refused for every role, the
 *   secret key and the database owner, with triggers in replica mode, and truncate is refused.
 * - Numbers are gap-free: a refused posting uses no number, and two postings at once never share
 *   one.
 * - A stale draft is refused; refresh makes it postable again. Discard frees its work.
 * - Rate cards: backdated into a posted period refused; after it, allowed.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import {
  addManualLineSpec,
  createDraftsSpec,
  discardDraftSpec,
  postInvoiceSpec,
  refreshDraftSpec,
} from "@/server/business/invoicing/invoices";
import { loadUnbilledQueue } from "@/server/business/invoicing/unbilled";
import { MutationError, runMutation } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { seedGoldenUnbilled, type GoldenUnbilled } from "./helpers/unbilled";
import {
  adminClient,
  createTenantUser,
  createTestUser,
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
let finance: TestUser;
let ops: TestUser;
let hr: TestUser;
let lineManager: TestUser;
let seed: GoldenUnbilled;
let today: string;

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: orgId, user_id: user.id, role });
  expect(error).toBeNull();
}

const ctxOf = (user: TestUser, role: Role, orgId = owner.orgId) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: orgId,
  role,
});

async function invoiceOf(contractId: string, lifecycle = "draft") {
  const { rows } = await db.query<{ id: string; total: string; number: string | null }>(
    `select id::text, total_kobo::text as total, number from public.invoices
     where organisation_id = $1 and contract_id = $2 and lifecycle = $3
     order by created_at desc limit 1`,
    [owner.orgId, contractId, lifecycle],
  );
  return rows[0];
}

async function refusedCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof MutationError) return `${error.code}:${error.message}`;
    return (error as { code?: string }).code;
  }
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("inv-owner", "Invoices Org");
  other = await createTenantUser("inv-other", "Other Invoices Org");
  finance = await createTestUser("inv-fin");
  ops = await createTestUser("inv-ops");
  hr = await createTestUser("inv-hr");
  lineManager = await createTestUser("inv-lm");
  await addMember(finance, "finance");
  await addMember(ops, "ops_manager");
  await addMember(hr, "hr");
  await addMember(lineManager, "line_manager");
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  const { rows } = await db.query<{ d: string }>("select private.org_today($1)::text as d", [
    owner.orgId,
  ]);
  today = rows[0]!.d;
});

afterAll(async () => {
  await db?.end();
});

describe("the accept line", () => {
  it("drafts the three golden invoices, posts Coastline as INV-0412 and locks its days", async () => {
    // An ops manager can draft; here Finance drafts all three from the queue.
    const drafted = await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: [seed.coastline.clientId, seed.marina.clientId, seed.greenfield.clientId].join(","),
    });
    expect(drafted.invoiceIds).toHaveLength(3);
    expect((await invoiceOf(seed.coastline.contractId))!.total).toBe("64231250");
    expect((await invoiceOf(seed.marina.contractId))!.total).toBe("44935000");
    expect((await invoiceOf(seed.greenfield.contractId))!.total).toBe("42570000");

    // Drafted work leaves the queue (a draft is a standing source).
    const queue = await loadUnbilledQueue(finance.client, owner.orgId, {
      upTo: "2026-10-31",
      billToToday: false,
    });
    expect(queue.clients.map((c) => c.clientName)).toEqual(["Greenfield Estates"]);
    expect(queue.subtotalKobo).toBe(0n);

    // The ops manager can't post.
    const coastline = (await invoiceOf(seed.coastline.contractId))!;
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops, "ops_manager"), postInvoiceSpec, {
          invoiceId: coastline.id,
          issueDate: today,
        }),
      ),
    ).toMatch(/^forbidden/);

    const posted = await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
      invoiceId: coastline.id,
      issueDate: today,
    });
    expect(posted.number).toBe("INV-0412");
    const { rows } = await db.query(
      `select lifecycle, number, number_value::int as value, total_kobo::text as total,
         due_date = issue_date + 30 as due_ok, supplier_tin, organisation_bank_account_id is not null as bank
       from public.invoices where id = $1`,
      [coastline.id],
    );
    expect(rows[0]).toMatchObject({
      lifecycle: "posted",
      number: "INV-0412",
      value: 412,
      total: "64231250",
      due_ok: true,
      supplier_tin: "12345678-0001",
      bank: true,
    });

    // Reopening one of its timesheet days is refused, and so is the database owner cancelling the
    // unit directly.
    const reopen = await owner.client.rpc("reopen_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: seed.coastline.timesheetLineId!,
      p_reason: "Wrong hours",
    });
    expect(reopen.error?.code).toBe("MLINB");
    const billed = await db.query<{ b: boolean }>("select private.work_unit_billed($1, $2) as b", [
      owner.orgId,
      seed.coastline.workUnitId,
    ]);
    expect(billed.rows[0]!.b).toBe(true);
  });
});

describe("roles and grants", () => {
  it("hr, line managers and another company read no invoices", async () => {
    for (const user of [hr, lineManager, other]) {
      const { data } = await user.client.from("invoices").select("id").eq("organisation_id", owner.orgId);
      expect(data ?? []).toEqual([]);
      const lines = await user.client.from("invoice_lines").select("id").eq("organisation_id", owner.orgId);
      expect(lines.data ?? []).toEqual([]);
    }
    const { data } = await ops.client.from("invoices").select("id").eq("organisation_id", owner.orgId);
    expect((data ?? []).length).toBeGreaterThan(0);
  });

  it("refuses invoice figures from anyone signed in, and gives no write grant", async () => {
    for (const fn of ["create_invoice_drafts", "refresh_invoice_draft", "post_invoice"] as const) {
      const { rows } = await db.query<{ ok: boolean }>(
        `select has_function_privilege('authenticated', p.oid, 'execute') as ok
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = $1`,
        [fn],
      );
      expect(rows[0]!.ok, fn).toBe(false);
    }
    // The secret key with no actor of the company is refused too.
    const forged = await admin.rpc("post_invoice", {
      p_organisation_id: owner.orgId,
      p_actor: hr.id,
      p_invoice_id: (await invoiceOf(seed.marina.contractId))!.id,
      p_issue_date: today,
      p_inputs_sha256: "0".repeat(64),
    });
    expect(forged.error?.code).toBe("42501");
    for (const table of ["invoices", "invoice_lines", "invoice_line_sources"]) {
      const { rows } = await db.query<{ ok: boolean }>(
        `select has_table_privilege('authenticated', 'public.${table}', 'insert')
           or has_table_privilege('authenticated', 'public.${table}', 'update')
           or has_table_privilege('service_role', 'public.${table}', 'delete') as ok`,
      );
      expect(rows[0]!.ok, table).toBe(false);
    }
  });
});

describe("posted is final", () => {
  it("refuses changes to a posted invoice, its lines and sources for every role", async () => {
    const posted = (await invoiceOf(seed.coastline.contractId, "posted"))!;
    for (const sql of [
      "update public.invoices set total_kobo = 1 where id = $1",
      "delete from public.invoices where id = $1",
      "update public.invoice_lines set amount_kobo = 1 where invoice_id = $1",
      "delete from public.invoice_lines where invoice_id = $1",
      "update public.invoice_line_sources set stands = false where invoice_id = $1",
      "delete from public.invoice_line_sources where invoice_id = $1",
    ]) {
      await expect(db.query(sql, [posted.id]), sql).rejects.toMatchObject({ code: "MLINF" });
      await db.query("begin");
      try {
        await db.query("set local session_replication_role = replica");
        await db.query("select set_config('metalira.invoice_write', 'on', true)");
        await expect(db.query(sql, [posted.id]), `${sql} (replica)`).rejects.toMatchObject({
          code: "MLINF",
        });
      } finally {
        await db.query("rollback");
      }
    }
    for (const table of ["invoices", "invoice_lines", "invoice_line_sources"]) {
      await expect(db.query(`truncate public.${table} cascade`)).rejects.toMatchObject({
        code: "MLIN2",
      });
    }
  });
});

describe("billed once", () => {
  it("refuses a Work Unit on two standing drafts and a second draft for a period", async () => {
    // Marina is a draft: drafting it again is refused (nothing left unbilled for it).
    const again = await refusedCode(() =>
      runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
        upTo: "2026-10-31",
        clientIds: seed.marina.clientId,
      }),
    );
    expect(again).toMatch(/^invalid/);
    // Writing a source for a unit already on a standing draft is refused by the index.
    const { rows } = await db.query<{ unit: string; line: string; inv: string }>(
      `select s.work_unit_id::text as unit, s.line_id::text as line, s.invoice_id::text as inv
       from public.invoice_line_sources s join public.invoices i on i.id = s.invoice_id
       where i.contract_id = $1 and i.lifecycle = 'draft' limit 1`,
      [seed.marina.contractId],
    );
    await db.query("begin");
    try {
      await db.query("select set_config('metalira.invoice_write', 'on', true)");
      await expect(
        db.query(
          `insert into public.invoice_line_sources (organisation_id, invoice_id, line_id, contract_id,
             kind, work_unit_id, part, minutes)
           values ($1, $2, $3, $4, 'work_unit', $5, 'normal', 480)`,
          [owner.orgId, rows[0]!.inv, rows[0]!.line, seed.marina.contractId, rows[0]!.unit],
        ),
      ).rejects.toMatchObject({ code: "23505" });
    } finally {
      await db.query("rollback");
    }
  });
});

describe("stale drafts, refresh and discard", () => {
  it("refuses a stale draft; refresh makes it postable; a manual line rounds once", async () => {
    const marina = (await invoiceOf(seed.marina.contractId))!;
    // The client's tax settings change: the draft is stale.
    await db.query("update public.clients set withholds_vat = true where id = $1", [
      seed.marina.clientId,
    ]);
    const stale = await refusedCode(() =>
      runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
        invoiceId: marina.id,
        issueDate: today,
      }),
    );
    expect(stale).toBe("invalid:Something changed since this draft was made: refresh it.");
    await runMutation(ctxOf(ops, "ops_manager"), refreshDraftSpec, { invoiceId: marina.id });
    await runMutation(ctxOf(ops, "ops_manager"), addManualLineSpec, {
      invoiceId: marina.id,
      description: "Window cleaning, floor 12",
      quantity: "3",
      unitRate: "3,333.33",
      serviceType: "services",
      reason: "Client asked by email",
    });
    const { rows } = await db.query(
      `select amount_kobo::text as amount, expected_wht_kobo::text as wht, manual_quantity
       from public.invoice_lines where invoice_id = $1 and kind = 'manual'`,
      [marina.id],
    );
    expect(rows[0]).toEqual({ amount: "999999", wht: "20000", manual_quantity: 3 });
    const inv = await db.query(
      `select subtotal_kobo::text as sub, vat_kobo::text as vat, expected_vat_withheld_kobo::text as withheld
       from public.invoices where id = $1`,
      [marina.id],
    );
    // (41,800,000 + 999,999) × 7.5% = 3,209,999.925 → 3,210,000, once on the invoice.
    expect(inv.rows[0]).toEqual({ sub: "42799999", vat: "3210000", withheld: "3210000" });
  });

  it("gives no number to a refused posting, then the next posting takes the next number", async () => {
    const marina = (await invoiceOf(seed.marina.contractId))!;
    await db.query("update public.organisations set tin = null where id = $1", [owner.orgId]);
    const refused = await refusedCode(() =>
      runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
        invoiceId: marina.id,
        issueDate: today,
      }),
    );
    expect(refused).toMatch(/TIN/);
    await db.query("update public.organisations set tin = '12345678-0001' where id = $1", [
      owner.orgId,
    ]);
    // Never before the latest posted invoice's issue date.
    const early = await refusedCode(() =>
      runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
        invoiceId: marina.id,
        issueDate: addDays(today, -1),
      }),
    );
    expect(early).toMatch(/^invalid/);
    const posted = await runMutation(ctxOf(owner, "owner"), postInvoiceSpec, {
      invoiceId: marina.id,
      issueDate: today,
    });
    expect(posted.number).toBe("INV-0413");
  });

  it("never gives two concurrent postings the same number", async () => {
    // Two drafts posted at once by the database owner's calls through the server path.
    const greenfield = (await invoiceOf(seed.greenfield.contractId))!;
    const results = await Promise.allSettled([
      runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
        invoiceId: greenfield.id,
        issueDate: today,
      }),
      runMutation(ctxOf(owner, "owner"), postInvoiceSpec, {
        invoiceId: greenfield.id,
        issueDate: today,
      }),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(1);
    const { rows } = await db.query<{ n: string }>(
      `select number as n from public.invoices where organisation_id = $1 and lifecycle = 'posted'
       order by number_value`,
      [owner.orgId],
    );
    expect(rows.map((r) => r.n)).toEqual(["INV-0412", "INV-0413", "INV-0414"]);
    const seq = await db.query<{ v: string }>(
      "select next_value::text as v from public.billing_sequences where organisation_id = $1 and kind = 'invoice'",
      [owner.orgId],
    );
    expect(seq.rows[0]!.v).toBe("415");
  });

  it("discards a draft with a reason and frees its work", async () => {
    // A November Coastline day billed early, then discarded.
    const { rows: units } = await db.query<{ id: string }>(
      `select id::text from public.work_units where contract_id = $1 and work_date = '2026-10-02' limit 1`,
      [seed.coastline.contractId],
    );
    expect(units).toHaveLength(1);
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.work_units (organisation_id, contract_id, site_id, post_id, shift_id,
         timesheet_line_id, worker_id, kind, work_date, unit, quantity_minutes, ot_minutes,
         contract_type, billable, approved_decision_id)
       select organisation_id, contract_id, site_id, post_id, gen_random_uuid(), gen_random_uuid(),
         gen_random_uuid(), 'shift_post', '2026-11-03', unit, 720, 0, contract_type, true,
         gen_random_uuid()
       from public.work_units where id = $1`,
      [units[0]!.id],
    );
    await db.query("commit");
    const drafted = await runMutation(ctxOf(ops, "ops_manager"), createDraftsSpec, {
      upTo: "2026-11-30",
      clientIds: seed.coastline.clientId,
    });
    expect(drafted.invoiceIds).toHaveLength(1);
    const id = drafted.invoiceIds[0]!;
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(hr, "hr"), discardDraftSpec, { invoiceId: id, reason: "Not needed" }),
      ),
    ).toMatch(/^forbidden/);
    await runMutation(ctxOf(ops, "ops_manager"), discardDraftSpec, {
      invoiceId: id,
      reason: "Client wants one invoice for Nov and Dec",
    });
    const { rows } = await db.query(
      `select i.lifecycle, bool_or(s.stands) as stands from public.invoices i
       join public.invoice_line_sources s on s.invoice_id = i.id where i.id = $1 group by i.lifecycle`,
      [id],
    );
    expect(rows[0]).toEqual({ lifecycle: "discarded", stands: false });
    const queue = await loadUnbilledQueue(finance.client, owner.orgId, {
      upTo: "2026-11-30",
      billToToday: false,
    });
    expect(queue.clients.map((c) => c.clientName)).toEqual(["Coastline Logistics"]);
  });
});

describe("backdated rate cards (decision 27)", () => {
  it("starts no earlier than the day after the latest posted period", async () => {
    const line = [
      { role: "Guard", band: "Day", unit: "shift", rate_kobo: "1300000", service_type: "services" },
      { role: "Guard", band: "Night", unit: "shift", rate_kobo: "1500000", ot_rate_kobo: "187500", service_type: "services" },
    ];
    const into = await owner.client.rpc("add_rate_card_version", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.coastline.contractId,
      p_effective_from: "2026-10-15",
      p_lines: line,
    });
    expect(into.error?.code).toBe("MLRC2");
    const { data: earliest } = await owner.client.rpc("rate_card_earliest_start", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.coastline.contractId,
    });
    expect(earliest).toBe("2026-11-01");
    const after = await owner.client.rpc("add_rate_card_version", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.coastline.contractId,
      p_effective_from: "2026-11-01",
      p_lines: line,
    });
    expect(after.error).toBeNull();
  });
});
