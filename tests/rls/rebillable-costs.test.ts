/**
 * Slice 7.4, rebillable costs on invoices, against the real database (migration
 * 20261210140000_rebillable_costs), through the server's own specs:
 * - Rebill terms: owner, super admin and Finance add a dated version (from today, up to a year
 *   ahead, MLRB2); the operations manager, HR and another company can't; a custom role hiding
 *   Invoices is refused with MLAR1; the table takes rows only through the function and is never
 *   changed (MLRB1), even by its owner; each save writes the row's audit row and a named
 *   `billing.contract_rebill_terms_set` event on the contract.
 * - The queue: a rebillable cost tagged to the contract's site or client, and materials issued to
 *   the site while the contract rebills them, wait on the contract; overhead never, a
 *   non-rebillable cost never, a person-tagged cost waits with its reason. Read by owner, admin,
 *   Finance and the operations manager of the company only.
 * - A draft bills each as its own line at cost plus the markup in force on the issue date (half up
 *   once), with VAT; a cost is billed once (the sources' unique indexes) and leaves the queue.
 * - Posting refuses a cost whose markup or figures changed since the draft (MLIN9) and a reversed
 *   cost; refresh brings it in line.
 * - A whole credit note puts the costs back in the queue.
 * - Review M1: a custom role hiding Costs and Stores reads only the items that will be billed;
 *   showing Costs adds the waiting cost entries.
 * - Review L1: overhead's revenue basis leaves out rebilled cost lines.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  postCreditNoteSchema,
  postCreditNoteSpec,
  previewPostCreditNote,
} from "@/server/business/collections/credit-notes";
import {
  createDraftsSpec,
  postInvoiceSpec,
  refreshDraftSpec,
} from "@/server/business/invoicing/invoices";
import { setContractRebillTermsSpec } from "@/server/business/invoicing/rebill-terms";
import { loadUnbilledInputsAndQueue } from "@/server/business/invoicing/unbilled";
import { loadRebillInputs } from "@/server/business/invoicing/rebill";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { saveItemSpec, saveStoreSpec } from "@/server/materials/stock";
import { logCostSpec, reverseCostSpec, seedCostCategoriesSpec } from "@/server/revenue/costs";
import type { Database } from "@/types/db";

import { moneyIn } from "./helpers/money-in";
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

const DENIED = "42501";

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
let directId = "";
let workerId = "";
let siteCostId = "";
let clientCostId = "";
let plainCostId = "";
let personCostId = "";
let movementId = "";
let issueCostKobo = 0n;
let draftId = "";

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
    if (error instanceof MutationError) return error.code;
    return (error as { code?: string }).code;
  }
}

async function dbCode(sql: string, params: unknown[]): Promise<string | undefined> {
  try {
    await db.query(sql, params);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

const halfUp = (cost: bigint, bps: bigint) => cost + (cost * bps * 2n + 10_000n) / 20_000n;

async function shaOf(invoiceId: string): Promise<string> {
  const { rows } = await db.query<{ sha: string }>(
    "select inputs_sha256 as sha from public.invoices where id = $1",
    [invoiceId],
  );
  return rows[0]!.sha;
}

/** The payment terms the invoice posts with (contract, then client, then company). */
async function termsOf(invoiceId: string): Promise<number> {
  const { rows } = await db.query<{ t: number }>(
    `select coalesce(c.billing_terms_days, cl.billing_terms_days, o.payment_terms_days) as t
     from public.invoices i
     join public.contracts c on c.id = i.contract_id
     join public.clients cl on cl.id = i.client_id
     join public.organisations o on o.id = i.organisation_id
     where i.id = $1`,
    [invoiceId],
  );
  return rows[0]!.t;
}

async function costLines(invoiceId: string) {
  const { rows } = await db.query<{
    description: string;
    amount: string;
    unit: string;
    vatable: boolean;
    wht: string;
    kind: string;
    cost: string;
    markup: number;
  }>(
    `select l.description, l.amount_kobo::text as amount, l.unit, l.vatable,
       l.expected_wht_kobo::text as wht, s.kind, s.cost_kobo::text as cost, s.markup_bps as markup
     from public.invoice_lines l
     join public.invoice_line_sources s on s.line_id = l.id
     where l.invoice_id = $1 and l.kind = 'cost'
     order by l.position`,
    [invoiceId],
  );
  return rows;
}

/** A member of the company holding a new custom role with Finance's pack and these areas. */
async function customMember(name: string, areas: string[]): Promise<TestUser> {
  const made = await owner.client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: name,
    p_packs: ["finance"],
    p_areas: areas,
  });
  expect(made.error).toBeNull();
  const user = await createTestUser(`rb-${name.toLowerCase().replace(/[^a-z]+/g, "-")}`);
  const { data: token, error } = await owner.client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: user.email,
    p_role: "custom",
    p_custom_role_id: made.data!,
  });
  expect(error).toBeNull();
  expect((await user.client.rpc("accept_membership_invite", { p_token: token! })).error).toBeNull();
  return user;
}

const waitingKeys = async () =>
  (await loadRebillInputs(finance.client, owner.orgId, { upTo: today })).costs.map((c) => ({
    id: c.costEntryId ?? c.stockMovementId,
    contract: c.contractId,
    reason: c.waitingReason,
  }));

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("rb-owner", "Rebill Org");
  other = await createTenantUser("rb-other", "Other Rebill Org");
  finance = await createTestUser("rb-fin");
  ops = await createTestUser("rb-ops");
  hr = await createTestUser("rb-hr");
  companyAdmin = await createTestUser("rb-admin");
  await addMember(finance, "finance");
  await addMember(ops, "ops_manager");
  await addMember(hr, "hr");
  await addMember(companyAdmin, "admin");
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  await db.query(`update public.organisations set industry = 'cleaning' where id = $1`, [
    owner.orgId,
  ]);
  const { rows } = await db.query<{ d: string }>("select private.org_today($1)::text as d", [
    owner.orgId,
  ]);
  today = rows[0]!.d;
  // One worker for a person-tagged cost (it always waits, reason worker).
  const worker = await db.query<{ id: string }>(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name,
       employment_type, start_date)
     values ($1, 'RB-00001', 'Rebill', 'Worker', 'permanent', '2025-01-06')
     returning id::text`,
    [owner.orgId],
  );
  workerId = worker.rows[0]!.id;
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("rebill terms", () => {
  it("are set by owner and Finance from today, never by the operations manager or HR", async () => {
    const terms = {
      contractId: seed.coastline.contractId,
      effectiveFrom: today,
      markup: "10",
      materials: "on",
      reason: "Agreed with the client",
    };
    for (const [user, role] of [
      [ops, "ops_manager"],
      [hr, "hr"],
      [companyAdmin, "admin"],
    ] as const) {
      expect(
        await refusedCode(() => runMutation(ctxOf(user, role), setContractRebillTermsSpec, terms)),
        role,
      ).toBe("forbidden");
      const { error } = await user.client.rpc("set_contract_rebill_terms", {
        p_organisation_id: owner.orgId,
        p_contract_id: seed.coastline.contractId,
        p_effective_from: today,
        p_markup_bps: 1000,
        p_rebill_materials: true,
        p_reason: "Not allowed",
      });
      expect(error?.code, role).toBe(DENIED);
    }
    const { error: otherError } = await other.client.rpc("set_contract_rebill_terms", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.coastline.contractId,
      p_effective_from: today,
      p_markup_bps: 1000,
      p_rebill_materials: true,
      p_reason: "Not allowed",
    });
    expect(otherError?.code).toBe(DENIED);

    // Yesterday, more than a year ahead, or over 100%: refused.
    const { rows } = await db.query<{ y: string; far: string }>(
      `select ($1::date - 1)::text as y, ($1::date + 367)::text as far`,
      [today],
    );
    for (const effectiveFrom of [rows[0]!.y, rows[0]!.far]) {
      expect(
        await refusedCode(() =>
          runMutation(ctxOf(finance, "finance"), setContractRebillTermsSpec, {
            ...terms,
            effectiveFrom,
          }),
        ),
      ).toBe("invalid");
    }
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), setContractRebillTermsSpec, {
          ...terms,
          markup: "100.5",
        }),
      ),
    ).toBe("invalid");
    const { error: over } = await finance.client.rpc("set_contract_rebill_terms", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.coastline.contractId,
      p_effective_from: today,
      p_markup_bps: 10_001,
      p_rebill_materials: false,
      p_reason: "Too much",
    });
    expect(over?.code).toBe("MLRB2");

    const saved = await runMutation(ctxOf(finance, "finance"), setContractRebillTermsSpec, terms);
    expect(saved.id).toMatch(/^[0-9a-f-]{36}$/);
    const { rows: audit } = await db.query<{ entity: string; action: string }>(
      `select entity, action from public.audit_log
       where organisation_id = $1 and (entity_id = $2 or entity_id = $3)
         and action in ('contract_rebill_terms.insert', 'billing.contract_rebill_terms_set')
       order by entity`,
      [owner.orgId, saved.id, seed.coastline.contractId],
    );
    expect(audit).toEqual([
      { entity: "contract_rebill_terms", action: "contract_rebill_terms.insert" },
      { entity: "contracts", action: "billing.contract_rebill_terms_set" },
    ]);
    // Read by the company's billing roles, never HR or another company.
    for (const [user, n] of [
      [ops, 1],
      [companyAdmin, 1],
      [hr, 0],
      [other, 0],
    ] as const) {
      const { data } = await user.client
        .from("contract_rebill_terms")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(data?.length ?? 0).toBe(n);
    }
  });

  it("are written only through the function and never changed (MLRB1)", async () => {
    const { error } = await finance.client.from("contract_rebill_terms").insert({
      organisation_id: owner.orgId,
      contract_id: seed.coastline.contractId,
      effective_from: today,
      markup_bps: 5000,
      reason: "Straight in",
      created_by: finance.id,
    });
    expect(error?.code).toBe(DENIED);
    expect(
      await dbCode(
        `insert into public.contract_rebill_terms (organisation_id, contract_id, effective_from,
           markup_bps, reason, created_by) values ($1, $2, $3, 5000, 'Straight in', $4)`,
        [owner.orgId, seed.coastline.contractId, today, owner.id],
      ),
    ).toBe("MLRB1");
    expect(
      await dbCode(
        `update public.contract_rebill_terms set markup_bps = 0 where organisation_id = $1`,
        [owner.orgId],
      ),
    ).toBe("MLRB1");
    expect(
      await dbCode(`delete from public.contract_rebill_terms where organisation_id = $1`, [
        owner.orgId,
      ]),
    ).toBe("MLRB1");
  });

  it("are refused to a custom role hiding Invoices (MLAR1)", async () => {
    const made = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "Books without invoices",
      p_packs: ["finance"],
      p_areas: ["people", "clients", "collections", "revenue", "settings"],
    });
    expect(made.error).toBeNull();
    const user = await createTestUser("rb-custom");
    const { data: token, error } = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: user.email,
      p_role: "custom",
      p_custom_role_id: made.data!,
    });
    expect(error).toBeNull();
    expect(
      (await user.client.rpc("accept_membership_invite", { p_token: token! })).error,
    ).toBeNull();
    const set = await user.client.rpc("set_contract_rebill_terms", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.coastline.contractId,
      p_effective_from: today,
      p_markup_bps: 0,
      p_rebill_materials: false,
      p_reason: "Hidden area",
    });
    expect(set.error?.code).toBe("MLAR1");
    const read = await user.client.rpc("rebillable_cost_inputs", {
      p_organisation_id: owner.orgId,
    });
    expect(read.error?.code).toBe("MLAR1");
  });
});

describe("the queue", () => {
  it("lists rebillable costs and materials by contract, and why the rest wait", async () => {
    await runMutation(ctxOf(finance, "finance"), seedCostCategoriesSpec, {});
    const { data } = await finance.client
      .from("cost_categories")
      .select("id, name")
      .eq("organisation_id", owner.orgId);
    directId = data!.find((c) => c.name === "Cleaning materials")!.id;
    const log = async (over: Record<string, string>) =>
      (
        await runMutation(ctxOf(finance, "finance"), logCostSpec, {
          categoryId: directId,
          amount: "30,000.00",
          entryDate: "2026-10-14",
          schedule: "one_off",
          tagKind: "site",
          tagId: seed.coastline.siteId,
          rebillable: "on",
          description: "Radio repair at the gate",
          ...over,
        })
      ).id;
    siteCostId = await log({});
    clientCostId = await log({
      amount: "5,000.00",
      entryDate: "2026-10-20",
      tagKind: "client",
      tagId: seed.coastline.clientId,
      description: "Courier for the client's keys",
    });
    plainCostId = await log({ rebillable: "", description: "Our own van fuel" });
    personCostId = await log({
      tagKind: "worker",
      tagId: workerId,
      description: "Uniform for one guard",
    });

    // Materials: the contract rebills them from 1 Oct (seeded as the database owner inside the
    // function's flag, as the terms can't be set in the past through the screen).
    await db.query("begin");
    await db.query("select set_config('metalira.rebill_terms_write', 'on', true)");
    await db.query(
      `insert into public.contract_rebill_terms (organisation_id, contract_id, effective_from,
         markup_bps, rebill_materials, reason, created_by)
       values ($1, $2, '2026-10-01', 1000, true, 'Agreed in the contract', $3)`,
      [owner.orgId, seed.coastline.contractId, owner.id],
    );
    await db.query("commit");
    const storeId = (
      await runMutation(ctxOf(ops, "ops_manager"), saveStoreSpec, {
        name: "Apapa store",
        siteId: seed.coastline.siteId,
      })
    ).id;
    const itemId = (
      await runMutation(ctxOf(ops, "ops_manager"), saveItemSpec, {
        name: "Bleach",
        unit: "litre",
      })
    ).id;
    const bought = await ops.client.rpc("record_stock_movement", {
      p_organisation_id: owner.orgId,
      p_store_id: storeId,
      p_item_id: itemId,
      p_kind: "purchase",
      p_qty_milli: "20000",
      p_total_kobo: "3000003",
      p_movement_date: "2026-10-05",
      p_supplier: "Mile 12 market",
    });
    expect(bought.error).toBeNull();
    const issued = await ops.client.rpc("record_stock_movement", {
      p_organisation_id: owner.orgId,
      p_store_id: storeId,
      p_item_id: itemId,
      p_kind: "issue",
      p_qty_milli: "10000",
      p_movement_date: "2026-10-20",
      p_site_id: seed.coastline.siteId,
    });
    expect(issued.error).toBeNull();
    const { rows } = await db.query<{ id: string; value: string }>(
      `select id::text, (-value_kobo)::text as value from public.stock_movements
       where organisation_id = $1 and kind = 'issue' and site_id = $2`,
      [owner.orgId, seed.coastline.siteId],
    );
    movementId = rows[0]!.id;
    issueCostKobo = BigInt(rows[0]!.value);

    const waiting = await waitingKeys();
    expect(waiting).toEqual(
      expect.arrayContaining([
        { id: siteCostId, contract: seed.coastline.contractId, reason: null },
        { id: clientCostId, contract: seed.coastline.contractId, reason: null },
        { id: movementId, contract: seed.coastline.contractId, reason: null },
      ]),
    );
    expect(waiting.some((w) => w.id === plainCostId)).toBe(false);
    expect(waiting).toContainEqual({ id: personCostId, contract: null, reason: "worker" });

    // Read by the company's billing roles only.
    expect(
      (await hr.client.rpc("rebillable_cost_inputs", { p_organisation_id: owner.orgId })).error
        ?.code,
    ).toBe(DENIED);
    expect(
      (await other.client.rpc("rebillable_cost_inputs", { p_organisation_id: owner.orgId })).error
        ?.code,
    ).toBe(DENIED);
    expect(
      (await ops.client.rpc("rebillable_cost_inputs", { p_organisation_id: owner.orgId })).error,
    ).toBeNull();
  });
  it("gives a role hiding Costs and Stores only the items that will be billed (review M1)", async () => {
    // The person-tagged cost waits (reason worker).
    expect(personCostId).not.toBe("");
    const billable = [siteCostId, clientCostId, movementId];
    const keysOf = async (user: TestUser) =>
      (await loadRebillInputs(user.client, owner.orgId, { upTo: today })).costs.map((c) => ({
        id: c.costEntryId ?? c.stockMovementId,
        kind: c.sourceKind,
        reason: c.waitingReason,
      }));

    const hidden = await customMember("Billing without costs", [
      "clients",
      "unbilled",
      "invoices",
      "collections",
    ]);
    const seenHidden = await keysOf(hidden);
    expect(seenHidden.map((k) => k.id)).toEqual(expect.arrayContaining(billable));
    expect(seenHidden.filter((k) => k.reason !== null)).toEqual([]);
    expect(seenHidden.some((k) => k.id === personCostId)).toBe(false);

    const withCosts = await customMember("Billing with costs", [
      "clients",
      "unbilled",
      "invoices",
      "collections",
      "revenue",
      "costs",
    ]);
    const seenCosts = await keysOf(withCosts);
    expect(seenCosts.map((k) => k.id)).toEqual(expect.arrayContaining(billable));
    expect(seenCosts).toContainEqual({ id: personCostId, kind: "cost_entry", reason: "worker" });
    // Waiting materials issues stay with Stores.
    expect(seenCosts.filter((k) => k.kind === "stock_movement" && k.reason !== null)).toEqual([]);

    // Finance (every area shown) reads them all, as before.
    expect((await waitingKeys()).some((k) => k.id === personCostId)).toBe(true);
  });
});

describe("the figure on Invoices and Money in (13.11)", () => {
  it("holds each cost once at its marked-up price, and says what waits", async () => {
    const f = await moneyIn(finance.client, owner.orgId, { clientId: seed.coastline.clientId });
    expect(f.toBill.kobo).toBe(59_750_000n + 3_300_000n + 550_000n + halfUp(issueCostKobo, 1000n));
    // With a client chosen, what waits without a contract isn't read, and the page says so.
    expect(f.toBill).toMatchObject({ waiting: 0, unsplit: true });
    const all = await moneyIn(finance.client, owner.orgId);
    // Three in all, the same three Ready to bill lists: Greenfield's two days with no rate and the
    // cost tagged to a person.
    const { queue } = await loadUnbilledInputsAndQueue(finance.client, owner.orgId, {
      upTo: all.toBill.upTo,
      billToToday: false,
    });
    const heldOut = queue.clients.flatMap((c) =>
      c.contracts.flatMap((k) =>
        k.heldOut.map((g) => ({ client: c.clientId, reason: g.reason, count: g.count })),
      ),
    );
    expect(heldOut).toEqual([
      { client: seed.greenfield.clientId, reason: "no_rate_line", count: 2 },
    ]);
    expect(queue.waitingCosts.map((c) => c.costEntryId)).toEqual([personCostId]);
    expect(queue.waitingMilestones).toEqual([]);
    expect(all.toBill).toMatchObject({ waiting: 3, unsplit: false });
  });
});

describe("drafts and posting", () => {
  it("bill each cost as its own line at cost plus the markup, once", async () => {
    await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: seed.coastline.clientId,
    });
    const { rows } = await db.query<{ id: string; sub: string; vat: string }>(
      `select id::text, subtotal_kobo::text as sub, vat_kobo::text as vat from public.invoices
       where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'`,
      [owner.orgId, seed.coastline.contractId],
    );
    draftId = rows[0]!.id;
    const lines = await costLines(draftId);
    expect(lines).toEqual([
      {
        description: "Radio repair at the gate",
        amount: "3300000",
        unit: "cost",
        vatable: true,
        wht: "0",
        kind: "cost_entry",
        cost: "3000000",
        markup: 1000,
      },
      {
        description: "Courier for the client's keys",
        amount: "550000",
        unit: "cost",
        vatable: true,
        wht: "0",
        kind: "cost_entry",
        cost: "500000",
        markup: 1000,
      },
      expect.objectContaining({
        description: "Materials: Bleach 10 L",
        amount: halfUp(issueCostKobo, 1000n).toString(),
        kind: "stock_movement",
        cost: issueCostKobo.toString(),
        markup: 1000,
      }),
    ]);
    const costs = 3_850_000n + halfUp(issueCostKobo, 1000n);
    expect(BigInt(rows[0]!.sub)).toBe(59_750_000n + costs);
    // VAT once on the invoice's VAT-able lines, half up.
    expect(BigInt(rows[0]!.vat)).toBe(((59_750_000n + costs) * 750n * 2n + 10_000n) / 20_000n);

    // Drafted costs leave the queue; a second source for one is refused by the unique index.
    const waiting = await waitingKeys();
    expect(waiting.some((w) => w.id === siteCostId || w.id === movementId)).toBe(false);
    await db.query("begin");
    await db.query("select set_config('metalira.invoice_write', 'on', true)");
    const twice = await dbCode(
      `insert into public.invoice_line_sources (organisation_id, invoice_id, line_id,
         contract_id, kind, cost_entry_id, cost_month, cost_kobo, markup_bps)
       select organisation_id, invoice_id, line_id, contract_id, kind, cost_entry_id, cost_month,
         cost_kobo, markup_bps
       from public.invoice_line_sources where cost_entry_id = $1`,
      [siteCostId],
    );
    await db.query("rollback");
    expect(twice).toBe("23505");
  });

  it("refuses a cost whose markup changed since the draft (MLIN9); refresh reprices it", async () => {
    await runMutation(ctxOf(finance, "finance"), setContractRebillTermsSpec, {
      contractId: seed.coastline.contractId,
      effectiveFrom: today,
      markup: "20",
      materials: "on",
      reason: "New agreement",
    });
    const refused = await admin.rpc("post_invoice", {
      p_organisation_id: owner.orgId,
      p_actor: finance.id,
      p_invoice_id: draftId,
      p_issue_date: today,
      p_inputs_sha256: await shaOf(draftId),
      p_terms_days: await termsOf(draftId),
    });
    expect(refused.error?.code).toBe("MLIN9");
    await runMutation(ctxOf(finance, "finance"), refreshDraftSpec, { invoiceId: draftId });
    expect((await costLines(draftId)).map((l) => [l.amount, l.markup])).toEqual([
      ["3600000", 2000],
      ["600000", 2000],
      [halfUp(issueCostKobo, 2000n).toString(), 2000],
    ]);
  });

  it("refuses a cost reversed after the draft; refresh takes it off", async () => {
    await runMutation(ctxOf(finance, "finance"), reverseCostSpec, {
      entryId: clientCostId,
      reason: "Logged on the wrong client",
    });
    const refused = await admin.rpc("post_invoice", {
      p_organisation_id: owner.orgId,
      p_actor: finance.id,
      p_invoice_id: draftId,
      p_issue_date: today,
      p_inputs_sha256: await shaOf(draftId),
      p_terms_days: await termsOf(draftId),
    });
    expect(refused.error?.code).toBe("MLIN9");
    await runMutation(ctxOf(finance, "finance"), refreshDraftSpec, { invoiceId: draftId });
    expect((await costLines(draftId)).map((l) => l.description)).toEqual([
      "Radio repair at the gate",
      "Materials: Bleach 10 L",
    ]);
  });

  it("posts, and a whole credit note puts the costs back in the queue", async () => {
    await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
      invoiceId: draftId,
      expectedSha: await shaOf(draftId),
      issueDate: today,
    });
    // Overhead's revenue basis leaves out the rebilled cost lines (review L1): the site's revenue
    // for October is its posted lines less kind cost.
    const { rows: sums } = await db.query<{ site: string; all: string; cost: string }>(
      `select il.site_id::text as site,
         sum(il.amount_kobo) filter (where il.kind <> 'deposit_deduction')::text as all,
         coalesce(sum(il.amount_kobo) filter (where il.kind = 'cost'), 0)::text as cost
       from public.invoice_lines il
       join public.invoices i on i.id = il.invoice_id
       where i.organisation_id = $1 and i.lifecycle = 'posted' and i.kind = 'regular'
         and i.period_to between '2026-10-01' and '2026-10-31' and il.site_id = $2
       group by il.site_id`,
      [owner.orgId, seed.coastline.siteId],
    );
    expect(BigInt(sums[0]!.cost)).toBeGreaterThan(0n);
    const basis = await finance.client.rpc("overhead_basis", {
      p_organisation_id: owner.orgId,
      p_from: "2026-10-01",
      p_to: "2026-10-31",
    });
    expect(basis.error).toBeNull();
    const basisRows = (
      basis.data as { rows: { month: string; siteId: string; revenueKobo: string | null }[] }
    ).rows;
    const coastline = basisRows.find(
      (r) => r.month === "2026-10-01" && r.siteId === seed.coastline.siteId,
    );
    expect(coastline?.revenueKobo).toBe((BigInt(sums[0]!.all) - BigInt(sums[0]!.cost)).toString());

    const note = { invoiceId: draftId, reason: "Billed in the wrong month", whole: "on" };
    const preview = await previewPostCreditNote(
      ctxOf(finance, "finance"),
      postCreditNoteSchema.parse(note),
    );
    await runMutation(ctxOf(finance, "finance"), postCreditNoteSpec, {
      ...note,
      expectedTotal: preview.expectedTotal,
      expectedOutstanding: preview.expectedOutstanding,
    });
    const { rows } = await db.query<{ stands: boolean; kind: string }>(
      `select stands, kind from public.invoice_line_sources
       where invoice_id = $1 and kind in ('cost_entry', 'stock_movement') order by kind`,
      [draftId],
    );
    expect(rows).toEqual([
      { stands: false, kind: "cost_entry" },
      { stands: false, kind: "stock_movement" },
    ]);
    const waiting = await waitingKeys();
    expect(waiting).toEqual(
      expect.arrayContaining([
        { id: siteCostId, contract: seed.coastline.contractId, reason: null },
        { id: movementId, contract: seed.coastline.contractId, reason: null },
      ]),
    );
  });
});
