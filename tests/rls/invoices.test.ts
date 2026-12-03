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
import crypto from "node:crypto";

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

/** The draft's inputs hash as a screen would show it (every draft and post form sends it). */
async function shaOf(invoiceId: string): Promise<string> {
  const { rows } = await db.query<{ sha: string }>(
    "select inputs_sha256 as sha from public.invoices where id = $1",
    [invoiceId],
  );
  return rows[0]!.sha;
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
  // The server path writes figures with the secret key (src/server/supabase/admin.ts).
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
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
      clientIds: [seed.coastline.clientId, seed.marina.clientId, seed.greenfield.clientId].join(
        ",",
      ),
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
      await refusedCode(async () =>
        runMutation(ctxOf(ops, "ops_manager"), postInvoiceSpec, {
          invoiceId: coastline.id,
          expectedSha: await shaOf(coastline.id),
          issueDate: today,
        }),
      ),
    ).toMatch(/^forbidden/);

    const posted = await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
      invoiceId: coastline.id,
      expectedSha: await shaOf(coastline.id),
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
      const { data } = await user.client
        .from("invoices")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(data ?? []).toEqual([]);
      const lines = await user.client
        .from("invoice_lines")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(lines.data ?? []).toEqual([]);
    }
    const { data } = await ops.client
      .from("invoices")
      .select("id")
      .eq("organisation_id", owner.orgId);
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
      p_terms_days: 30,
    });
    expect(forged.error?.code).toBe("42501");
    for (const table of ["invoices", "invoice_lines", "invoice_line_sources"]) {
      const { rows } = await db.query<{ ok: boolean }>(
        `select bool_or(has_table_privilege(r, 'public.${table}', p)) as ok
         from unnest(array['authenticated', 'service_role']) r,
           unnest(array['insert', 'update', 'delete', 'truncate']) p`,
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
    const again = await refusedCode(async () =>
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
    const stale = await refusedCode(async () =>
      runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
        invoiceId: marina.id,
        expectedSha: await shaOf(marina.id),
        issueDate: today,
      }),
    );
    expect(stale).toBe("invalid:Something changed since this draft was made: refresh it.");
    await runMutation(ctxOf(ops, "ops_manager"), refreshDraftSpec, { invoiceId: marina.id });
    await runMutation(ctxOf(ops, "ops_manager"), addManualLineSpec, {
      invoiceId: marina.id,
      expectedSha: await shaOf(marina.id),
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

  it("refuses payment terms that aren't the ones it posts with, giving no number (6.10b, money L1)", async () => {
    const marina = (await invoiceOf(seed.marina.contractId))!;
    const { rows: terms } = await db.query<{ t: number }>(
      `select coalesce(c.billing_terms_days, cl.billing_terms_days, o.payment_terms_days) as t
       from public.invoices i
       join public.contracts c on c.id = i.contract_id
       join public.clients cl on cl.id = i.client_id
       join public.organisations o on o.id = i.organisation_id
       where i.id = $1`,
      [marina.id],
    );
    const seqBefore = await db.query<{ v: string | null }>(
      `select (select next_value::text from public.billing_sequences
        where organisation_id = $1 and kind = 'invoice') as v`,
      [owner.orgId],
    );
    for (const wrong of [terms[0]!.t + 1, null]) {
      const refused = await admin.rpc("post_invoice", {
        p_organisation_id: owner.orgId,
        p_actor: finance.id,
        p_invoice_id: marina.id,
        p_issue_date: today,
        p_inputs_sha256: await shaOf(marina.id),
        p_terms_days: wrong as number,
      });
      expect(refused.error?.code, String(wrong)).toBe("MLIN9");
      expect(refused.error?.message).toBe(
        "Something changed since this draft was made: refresh it.",
      );
    }
    expect((await invoiceOf(seed.marina.contractId))?.id).toBe(marina.id);
    const seqAfter = await db.query<{ v: string | null }>(
      `select (select next_value::text from public.billing_sequences
        where organisation_id = $1 and kind = 'invoice') as v`,
      [owner.orgId],
    );
    expect(seqAfter.rows[0]!.v).toBe(seqBefore.rows[0]!.v);
    // The refused postings left no "posted" audit row.
    const { rows: audit } = await db.query(
      `select 1 from public.audit_log
       where organisation_id = $1 and action = 'invoice.posted' and entity_id = $2`,
      [owner.orgId, marina.id],
    );
    expect(audit).toEqual([]);
  });

  it("gives no number to a refused posting, then the next posting takes the next number", async () => {
    const marina = (await invoiceOf(seed.marina.contractId))!;
    await db.query("update public.organisations set tin = null where id = $1", [owner.orgId]);
    const refused = await refusedCode(async () =>
      runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
        invoiceId: marina.id,
        expectedSha: await shaOf(marina.id),
        issueDate: today,
      }),
    );
    expect(refused).toMatch(/TIN/);
    await db.query("update public.organisations set tin = '12345678-0001' where id = $1", [
      owner.orgId,
    ]);
    // Never before the latest posted invoice's issue date.
    const early = await refusedCode(async () =>
      runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
        invoiceId: marina.id,
        expectedSha: await shaOf(marina.id),
        issueDate: addDays(today, -1),
      }),
    );
    expect(early).toMatch(/^invalid/);
    const posted = await runMutation(ctxOf(owner, "owner"), postInvoiceSpec, {
      invoiceId: marina.id,
      expectedSha: await shaOf(marina.id),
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
        expectedSha: await shaOf(greenfield.id),
        issueDate: today,
      }),
      runMutation(ctxOf(owner, "owner"), postInvoiceSpec, {
        invoiceId: greenfield.id,
        expectedSha: await shaOf(greenfield.id),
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
      await refusedCode(async () =>
        runMutation(ctxOf(hr, "hr"), discardDraftSpec, {
          invoiceId: id,
          expectedSha: await shaOf(id),
          reason: "Not needed",
        }),
      ),
    ).toMatch(/^forbidden/);
    // Slice L2.8 review: the hash is compared under the row lock, as posting does (MLIN9).
    const stale = await ops.client.rpc("discard_invoice_draft", {
      p_organisation_id: owner.orgId,
      p_invoice_id: id,
      p_reason: "Client wants one invoice for Nov and Dec",
      p_expected_sha: "0".repeat(64),
    });
    expect(stale.error?.code).toBe("MLIN9");
    const malformed = await ops.client.rpc("discard_invoice_draft", {
      p_organisation_id: owner.orgId,
      p_invoice_id: id,
      p_reason: "Client wants one invoice for Nov and Dec",
      p_expected_sha: "not a hash",
    });
    expect(malformed.error?.code).toBe("22023");
    await runMutation(ctxOf(ops, "ops_manager"), discardDraftSpec, {
      invoiceId: id,
      expectedSha: await shaOf(id),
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
    // Coastline's November day is unbilled again; Greenfield shows only its held-out nights.
    expect(queue.clients.filter((c) => c.invoiceCount > 0).map((c) => c.clientName)).toEqual([
      "Coastline Logistics",
    ]);
    expect(queue.subtotalKobo).toBe(1_250_000n);
  });
});

describe("backdated rate cards (decision 27)", () => {
  it("starts no earlier than the day after the latest posted period", async () => {
    const line = [
      { role: "Guard", band: "Day", unit: "shift", rate_kobo: "1300000", service_type: "services" },
      {
        role: "Guard",
        band: "Night",
        unit: "shift",
        rate_kobo: "1500000",
        ot_rate_kobo: "187500",
        service_type: "services",
      },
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

describe("review follow-ups", () => {
  it("keeps the private invoice functions away from signed-in users", async () => {
    for (const fn of [
      "private.create_invoice_drafts(uuid, uuid, jsonb)",
      "private.refresh_invoice_draft(uuid, uuid, uuid, text, jsonb, text)",
      "private.post_invoice(uuid, uuid, uuid, date, text)",
      "private.invoice_server_actor(uuid, uuid, text[], text)",
      "private.write_invoice_draft_lines(uuid, uuid, jsonb)",
      "private.invoice_draft_header(uuid, jsonb)",
      "private.work_unit_billed(uuid, uuid)",
      "private.work_unit_on_invoice(uuid, uuid)",
      "private.fixed_period_billed_ranges(uuid, uuid)",
      "private.rate_card_earliest_start(uuid, uuid)",
    ]) {
      const { rows } = await db.query<{ ok: boolean }>(
        `select has_function_privilege('authenticated', '${fn}', 'execute') as ok`,
      );
      expect(rows[0]!.ok, fn).toBe(false);
    }
    // A signed-in user's own call is refused even where a grant would exist.
    const own = await finance.client.rpc("post_invoice", {
      p_organisation_id: owner.orgId,
      p_actor: finance.id,
      p_invoice_id: (await invoiceOf(seed.coastline.contractId, "posted"))!.id,
      p_issue_date: today,
      p_inputs_sha256: "0".repeat(64),
      p_terms_days: 30,
    });
    expect(own.error?.code).toBe("42501");
    // The database checks the actor's role too: an ops manager can't post.
    const opsActor = await admin.rpc("post_invoice", {
      p_organisation_id: owner.orgId,
      p_actor: ops.id,
      p_invoice_id: (await invoiceOf(seed.coastline.contractId, "posted"))!.id,
      p_issue_date: today,
      p_inputs_sha256: "0".repeat(64),
      p_terms_days: 30,
    });
    expect(opsActor.error?.code).toBe("42501");
  });

  it("drafts a fixed-monthly contract with a services and a management-fee month line", async () => {
    const ids = {
      client: crypto.randomUUID(),
      site: crypto.randomUUID(),
      contract: crypto.randomUUID(),
      card: crypto.randomUUID(),
    };
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.clients (id, organisation_id, name, legal_name, deducts_wht, withholds_vat)
         values ($1, $2, 'Harbour FM Client', 'Harbour FM Client Ltd', 'expected', false)`,
        [ids.client, owner.orgId],
      );
      await db.query(
        `insert into public.sites (id, organisation_id, client_id, kind, name)
         values ($1, $2, $3, 'client', 'Harbour Tower')`,
        [ids.site, owner.orgId, ids.client],
      );
      await db.query(
        `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
           start_date, go_live_date, billing_frequency, vat_applies, status, activated_at)
         values ($1, $2, $3, 'CTR-FM-1', 'Harbour facility management', 'fixed_monthly',
           '2026-10-01', '2026-10-01', 'monthly', true, 'draft', now())`,
        [ids.contract, owner.orgId, ids.client],
      );
      await db.query(
        `insert into public.contract_sites (organisation_id, contract_id, site_id) values ($1, $2, $3)`,
        [owner.orgId, ids.contract, ids.site],
      );
      await db.query(
        `insert into public.rate_cards (id, organisation_id, contract_id, effective_from)
         values ($1, $2, $3, '2026-10-01')`,
        [ids.card, owner.orgId, ids.contract],
      );
      await db.query(
        `insert into public.rate_card_lines (organisation_id, rate_card_id, role, band, unit,
           rate_kobo, service_type, wht_rate_bps, sort_order)
         values ($1, $2, 'Facility services', 'standard', 'month', 90000000, 'services', 200, 0),
                ($1, $2, 'Management fee', 'standard', 'month', 10000000, 'management_fee', 500, 1)`,
        [owner.orgId, ids.card],
      );
      // The rate card guard runs even in replica mode (slice 6.10): the past-dated card goes on
      // while the contract is a draft, then the contract goes live.
      await db.query(`update public.contracts set status = 'active' where id = $1`, [ids.contract]);
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
    const drafted = await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: ids.client,
    });
    expect(drafted.invoiceIds).toHaveLength(1);
    const { rows } = await db.query(
      `select subtotal_kobo::text as sub, vat_kobo::text as vat, expected_wht_kobo::text as wht,
         (select count(*)::int from public.invoice_lines l where l.invoice_id = i.id) as lines
       from public.invoices i where i.id = $1`,
      [drafted.invoiceIds[0]],
    );
    // ₦900,000 at 2% plus ₦100,000 at 5% = ₦23,000 WHT (RULES_NIGERIA: always split).
    expect(rows[0]).toEqual({ sub: "100000000", vat: "7500000", wht: "2300000", lines: 2 });
    // The days are billed: drafting again finds nothing.
    expect(
      await refusedCode(async () =>
        runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
          upTo: "2026-10-31",
          clientIds: ids.client,
        }),
      ),
    ).toMatch(/^invalid/);
  });
});
