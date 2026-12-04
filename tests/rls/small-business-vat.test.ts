/**
 * Slice AC.2, the NTA 2025 small-business VAT test, against the real database (migration
 * 20261206020000_small_business_vat), through the server's own specs:
 * - small_business_declarations: only owner, super admin and Finance record one (ops manager,
 *   admin, HR and another company refused, on screen and by a direct call); refused while the
 *   company is VAT registered (MLSB1); insert-only (no member writes the table, the guard refuses
 *   updates, deletes and truncation even for the table owner: MLSB2); audited; read by owner,
 *   admin, Finance and the operations manager (drafts hash it), never by HR or another company.
 * - The footer: a not_registered invoice posted while the latest declaration says yes to all
 *   three prints "VAT Exempt – Small Business (NTA 2025)", one posted after a "no" prints nothing,
 *   and the first keeps its footer. A declaration that flips the footer makes a draft stale.
 * - small_business_turnover: what was invoiced by day, before VAT, for the roles that read
 *   invoices; at most 400 days; HR and another company refused.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SMALL_BUSINESS_FOOTER } from "@/lib/billing/vat";
import { declareSmallBusinessSpec } from "@/server/business/invoicing/billing-settings";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { MutationError, runMutation } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { seedGoldenUnbilled, type GoldenUnbilled } from "./helpers/unbilled";
import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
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
let ops: TestUser;
let hr: TestUser;
let companyAdmin: TestUser;
let seed: GoldenUnbilled;
let today = "";

async function addMember(user: TestUser, role: Role) {
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

const ctxOf = (user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: owner.orgId,
  role,
});

async function refusedCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof MutationError) return `${error.code}:${error.message}`;
    return (error as { code?: string }).code;
  }
}

const declare = (user: TestUser, yes: [boolean, boolean, boolean], org = owner.orgId) =>
  user.client.rpc("record_small_business_declaration", {
    p_organisation_id: org,
    p_turnover_within_limit: yes[0],
    p_fixed_assets_within_limit: yes[1],
    p_no_professional_services: yes[2],
  });

async function draftOf(contractId: string) {
  const { rows } = await db.query<{ id: string; sha: string }>(
    `select id::text, inputs_sha256 as sha from public.invoices
     where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'`,
    [owner.orgId, contractId],
  );
  return rows[0]!;
}

async function post(contractId: string) {
  const d = await draftOf(contractId);
  await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
    invoiceId: d.id,
    expectedSha: d.sha,
    issueDate: today,
  });
  return d.id;
}

async function footerOf(invoiceId: string) {
  const { rows } = await db.query<{ treatment: string; footer: string | null }>(
    `select vat_treatment as treatment, small_business_footer as footer
     from public.invoices where id = $1`,
    [invoiceId],
  );
  return rows[0]!;
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("sb-owner", "Small Business Org");
  other = await createTenantUser("sb-other", "Other Small Business Org");
  finance = await createTestUser("sb-fin");
  ops = await createTestUser("sb-ops");
  hr = await createTestUser("sb-hr");
  companyAdmin = await createTestUser("sb-admin");
  await addMember(finance, "finance");
  await addMember(ops, "ops_manager");
  await addMember(hr, "hr");
  await addMember(companyAdmin, "admin");
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  // Test setup only: the company isn't VAT registered (the seed registers it).
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  await db.query(
    `update public.organisations set vat_registered = false, vat_registered_from = null
     where id = $1`,
    [owner.orgId],
  );
  await db.query("commit");
  const { rows } = await db.query<{ d: string }>("select private.org_today($1)::text as d", [
    owner.orgId,
  ]);
  today = rows[0]!.d;
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("the declaration", () => {
  it("is recorded only by owner, super admin and Finance, never for another company", async () => {
    for (const [user, role] of [
      [ops, "ops_manager"],
      [companyAdmin, "admin"],
      [hr, "hr"],
    ] as const) {
      expect((await declare(user, [true, true, true])).error?.code, role).toBe("42501");
      expect(
        await refusedCode(() =>
          runMutation(ctxOf(user, role), declareSmallBusinessSpec, {
            turnover: "on",
            fixedAssets: "on",
            noProfessional: "on",
          }),
        ),
        role,
      ).toMatch(/^forbidden/);
    }
    expect((await declare(other, [true, true, true])).error?.code).toBe("42501");
    const { rows } = await db.query(
      "select count(*)::int as n from public.small_business_declarations where organisation_id = $1",
      [owner.orgId],
    );
    expect(rows[0]).toEqual({ n: 0 });
  });

  it("is refused while the company is VAT registered", async () => {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query("update public.organisations set vat_registered = true where id = $1", [
      owner.orgId,
    ]);
    await db.query("commit");
    try {
      expect((await declare(owner, [true, true, true])).error?.code).toBe("MLSB1");
      expect(
        await refusedCode(() =>
          runMutation(ctxOf(finance, "finance"), declareSmallBusinessSpec, { turnover: "on" }),
        ),
      ).toMatch(/^invalid:Your company is VAT registered/);
    } finally {
      await db.query("begin");
      await db.query("set local session_replication_role = replica");
      await db.query("update public.organisations set vat_registered = false where id = $1", [
        owner.orgId,
      ]);
      await db.query("commit");
    }
  });

  it("is recorded by Finance with who and when, audited, and read by the right roles", async () => {
    const result = await runMutation(ctxOf(finance, "finance"), declareSmallBusinessSpec, {
      turnover: "on",
      fixedAssets: "on",
      noProfessional: "on",
    });
    expect(result.qualifies).toBe(true);
    const { rows } = await db.query(
      `select turnover_within_limit, fixed_assets_within_limit, no_professional_services,
         declared_by::text
       from public.small_business_declarations where id = $1`,
      [result.id],
    );
    expect(rows[0]).toEqual({
      turnover_within_limit: true,
      fixed_assets_within_limit: true,
      no_professional_services: true,
      declared_by: finance.id,
    });
    const { rows: audit } = await db.query(
      `select count(*)::int as n from public.audit_log
       where organisation_id = $1 and entity = 'small_business_declarations'
         and entity_id = $2 and actor_id = $3`,
      [owner.orgId, result.id, finance.id],
    );
    expect(audit[0]).toEqual({ n: 1 });
    for (const [user, n] of [
      [owner, 1],
      [finance, 1],
      [ops, 1],
      [companyAdmin, 1],
      [hr, 0],
      [other, 0],
    ] as const) {
      const { data, error } = await user.client
        .from("small_business_declarations")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(error).toBeNull();
      expect(data?.length).toBe(n);
    }
  });

  it("is kept as written: no member writes it, and the guard refuses even the table owner", async () => {
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.small_business_declarations where organisation_id = $1 limit 1",
      [owner.orgId],
    );
    const id = rows[0]!.id;
    const insert = await owner.client.from("small_business_declarations").insert({
      organisation_id: owner.orgId,
      turnover_within_limit: true,
      fixed_assets_within_limit: true,
      no_professional_services: true,
      declared_by: owner.id,
    });
    expect(insert.error?.code).toBe("42501");
    const update = await owner.client
      .from("small_business_declarations")
      .update({ no_professional_services: false })
      .eq("id", id);
    expect(update.error?.code).toBe("42501");
    const remove = await owner.client.from("small_business_declarations").delete().eq("id", id);
    expect(remove.error?.code).toBe("42501");
    for (const sql of [
      "update public.small_business_declarations set no_professional_services = false where id = $1",
      "delete from public.small_business_declarations where id = $1",
    ]) {
      await expect(db.query(sql, [id])).rejects.toMatchObject({ code: "MLSB2" });
    }
    await expect(db.query("truncate public.small_business_declarations")).rejects.toMatchObject({
      code: "MLSB2",
    });
    const { rows: kept } = await db.query(
      "select no_professional_services from public.small_business_declarations where id = $1",
      [id],
    );
    expect(kept[0]).toEqual({ no_professional_services: true });
  });
});

describe("the footer, kept at posting", () => {
  let coastline = "";

  it("prints on an invoice posted while the declaration meets all three conditions", async () => {
    await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: [seed.coastline.clientId, seed.marina.clientId, seed.greenfield.clientId].join(
        ",",
      ),
    });
    coastline = await post(seed.coastline.contractId);
    expect(await footerOf(coastline)).toEqual({
      treatment: "not_registered",
      footer: SMALL_BUSINESS_FOOTER,
    });
  });

  it("makes a draft stale when a new declaration flips the footer, and then prints nothing", async () => {
    const marina = await draftOf(seed.marina.contractId);
    await runMutation(ctxOf(owner, "owner"), declareSmallBusinessSpec, {
      turnover: "on",
      fixedAssets: "on",
      // Unticked: provides professional services.
    });
    const stale = await refusedCode(() =>
      runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
        invoiceId: marina.id,
        expectedSha: marina.sha,
        issueDate: today,
      }),
    );
    expect(stale).toBe("invalid:Something changed since this draft was made: refresh it.");
    // Any write to the draft (a refresh, posting) takes the footer from the latest declaration:
    // none now.
    expect((await footerOf(marina.id)).footer).toBe(SMALL_BUSINESS_FOOTER);
    await db.query("begin");
    await db.query("select set_config('metalira.invoice_write', 'on', true)");
    await db.query("update public.invoices set inputs_sha256 = inputs_sha256 where id = $1", [
      marina.id,
    ]);
    await db.query("commit");
    expect((await footerOf(marina.id)).footer).toBe("");
    // The posted invoice keeps the footer it was posted with.
    expect((await footerOf(coastline)).footer).toBe(SMALL_BUSINESS_FOOTER);
  });

  it("never changes on a posted invoice, and never prints on another treatment", async () => {
    await db.query("begin");
    try {
      await db.query("select set_config('metalira.invoice_write', 'on', true)");
      await expect(
        db.query("update public.invoices set small_business_footer = '' where id = $1", [
          coastline,
        ]),
      ).rejects.toMatchObject({ code: "MLINF" });
    } finally {
      await db.query("rollback");
    }
    expect((await footerOf(coastline)).footer).toBe(SMALL_BUSINESS_FOOTER);
    const { rows } = await db.query(
      `select count(*)::int as n from public.invoices
       where small_business_footer <> '' and vat_treatment <> 'not_registered'`,
    );
    expect(rows[0]).toEqual({ n: 0 });
  });
});

describe("what the company invoiced", () => {
  it("sums by day before VAT for the invoice readers, and refuses the rest", async () => {
    const { rows } = await db.query<{ total: string }>(
      `select sum(subtotal_kobo)::text as total from public.invoices
       where organisation_id = $1 and lifecycle = 'posted'`,
      [owner.orgId],
    );
    for (const user of [owner, finance, ops, companyAdmin]) {
      const { data, error } = await user.client.rpc("small_business_turnover", {
        p_organisation_id: owner.orgId,
        p_from: "2026-01-01",
        p_to: today,
      });
      expect(error).toBeNull();
      const sum = (data ?? []).reduce((s, r) => s + BigInt(r.net_kobo), 0n);
      expect(sum.toString()).toBe(rows[0]!.total);
    }
    for (const user of [hr, other]) {
      const { error } = await user.client.rpc("small_business_turnover", {
        p_organisation_id: owner.orgId,
        p_from: "2026-01-01",
        p_to: today,
      });
      expect(error?.code).toBe("42501");
    }
    const wide = await owner.client.rpc("small_business_turnover", {
      p_organisation_id: owner.orgId,
      p_from: "2025-01-01",
      p_to: "2026-12-31",
    });
    expect(wide.error?.code).toBe("22023");
  });
});
