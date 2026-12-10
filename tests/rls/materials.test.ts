/**
 * Slice 7.2, the materials store, against the real database (migration
 * 20261210120000_materials_store), through the server's own specs where there is one:
 * - Phase 7 done-when item 2: fixtures/materials/three-sites.json, one bulk purchase issued across
 *   three sites, each share at the moving weighted average (private.stock_average_value), adding
 *   up to the purchase exactly, with nothing left on hand.
 * - Roles: owner, super admin and the operations manager set up stores and items and move stock;
 *   a store's keeper moves stock and counts in that store only; Finance and admin read; HR, a line
 *   manager who keeps nothing and another company read nothing. A custom role hiding Stores is
 *   refused with MLAR1 and reads nothing.
 * - Below zero refused (MLSK3); only a manager overrides, with a reason (MLSK4).
 * - Transfers are a pair with one value; a count posts adjustments; equipment above N100,000 a
 *   unit goes to costs as a 12-month spread (MLSK5, MLSK6) and never comes back as stock while
 *   its cost stands (MLSKB); a count is refused when the ledger moved since it was opened (MLSKA).
 * - Insert-only: the guards refuse changes to movements, counts and lines (MLSK1) and deletes of
 *   stores and items (MLSK2), even for the table owner; members hold no write grants.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import fixture from "../../fixtures/materials/three-sites.json";
import expected from "../../fixtures/materials/three-sites.expected.json";
import { lagosToday } from "@/lib/dates";
import { MutationError, runMutation } from "@/server/identity/mutate";
import {
  loadOnHand,
  postCountSpec,
  recordMovementSpec,
  saveItemSpec,
  saveStoreSpec,
  seedItemsSpec,
} from "@/server/materials/stock";
import type { Database } from "@/types/db";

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
let keeper: TestUser;
let lineManager: TestUser;
let today = "";
let officeId = "";
const siteIds = new Map<string, string>();
let storeId = "";
let otherStoreId = "";
let bleachId = "";

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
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

const moveRpc = (
  user: TestUser,
  args: Partial<Database["public"]["Functions"]["record_stock_movement"]["Args"]> = {},
) =>
  user.client.rpc("record_stock_movement", {
    p_organisation_id: owner.orgId,
    p_store_id: storeId,
    p_item_id: bleachId,
    p_kind: "issue",
    p_qty_milli: "1000",
    p_movement_date: today,
    p_site_id: siteIds.get("Apapa Warehouse 1"),
    ...args,
  });

async function position(store: string, item: string) {
  const { rows } = await db.query<{ qty: string; value: string }>(
    `select coalesce(sum(qty_milli), 0)::text as qty, coalesce(sum(value_kobo), 0)::text as value
     from public.stock_movements where store_id = $1 and item_id = $2`,
    [store, item],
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
  today = lagosToday();
  owner = await createTenantUser("stock-owner", "Stock Org");
  other = await createTenantUser("stock-other", "Stock Other Org");
  finance = await createTestUser("stock-fin");
  ops = await createTestUser("stock-ops");
  hr = await createTestUser("stock-hr");
  companyAdmin = await createTestUser("stock-admin");
  keeper = await createTestUser("stock-keeper");
  lineManager = await createTestUser("stock-lm");
  await addMember(finance, "finance");
  await addMember(ops, "ops_manager");
  await addMember(hr, "hr");
  await addMember(companyAdmin, "admin");
  await addMember(keeper, "line_manager");
  await addMember(lineManager, "line_manager");
  await db.query(`update public.organisations set industry = 'cleaning' where id = $1`, [
    owner.orgId,
  ]);
  const office = await db.query<{ id: string }>(
    `select id::text from public.sites where organisation_id = $1 and kind = 'office' limit 1`,
    [owner.orgId],
  );
  const { rows } = await db.query<{ id: string }>(
    `insert into public.clients (organisation_id, name) values ($1, 'Harbour Freight')
     returning id::text`,
    [owner.orgId],
  );
  for (const name of ["Apapa Warehouse 1", "Ikeja Mall", "Lekki Towers"]) {
    const site = await db.query<{ id: string }>(
      `insert into public.sites (organisation_id, client_id, name) values ($1, $2, $3)
       returning id::text`,
      [owner.orgId, rows[0]!.id, name],
    );
    siteIds.set(name, site.rows[0]!.id);
  }
  officeId = office.rows[0]?.id ?? siteIds.get("Ikeja Mall")!;
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("setting up", () => {
  it("adds the suggested items for the industry once, for managers only", async () => {
    expect(
      await refusedCode(() => runMutation(ctxOf(companyAdmin, "admin"), seedItemsSpec, {})),
    ).toBe("forbidden");
    expect(
      (await hr.client.rpc("seed_stock_items", { p_organisation_id: owner.orgId })).error?.code,
    ).toBe(DENIED);
    const first = await runMutation(ctxOf(ops, "ops_manager"), seedItemsSpec, {});
    expect(first.added).toBe(13);
    expect((await runMutation(ctxOf(owner, "owner"), seedItemsSpec, {})).added).toBe(0);
    const { data } = await finance.client
      .from("items")
      .select("id, name, unit, is_equipment")
      .eq("organisation_id", owner.orgId);
    expect(data?.find((i) => i.name === "Floor scrubbers")?.is_equipment).toBe(true);
    bleachId = data!.find((i) => i.name === "Bleach")!.id;
  });

  it("adds stores with a keeper who is a manager, never HR's login (MLSK8)", async () => {
    const memberships = await db.query<{ id: string; user_id: string }>(
      `select id::text, user_id::text from public.memberships where organisation_id = $1`,
      [owner.orgId],
    );
    const idOf = (u: TestUser) => memberships.rows.find((m) => m.user_id === u.id)!.id;
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), saveStoreSpec, {
          name: "Not allowed",
          siteId: officeId,
        }),
      ),
    ).toBe("forbidden");
    expect(
      (
        await ops.client.rpc("save_store", {
          p_organisation_id: owner.orgId,
          p_name: "HR keeps it",
          p_site_id: officeId,
          p_keeper_membership_id: idOf(hr),
        })
      ).error?.code,
    ).toBe("MLSK8");
    storeId = (
      await runMutation(ctxOf(ops, "ops_manager"), saveStoreSpec, {
        name: fixture.store,
        siteId: officeId,
        keeperMembershipId: idOf(keeper),
      })
    ).id;
    otherStoreId = (
      await runMutation(ctxOf(owner, "owner"), saveStoreSpec, {
        name: "Lekki site store",
        siteId: siteIds.get("Lekki Towers"),
      })
    ).id;
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops, "ops_manager"), saveStoreSpec, {
          name: "HEAD OFFICE store",
          siteId: officeId,
        }),
      ),
    ).toBe("invalid");
    expect(await dbCode(`delete from public.stores where id = $1`, [storeId])).toBe("MLSK2");
    expect(await dbCode(`delete from public.items where id = $1`, [bleachId])).toBe("MLSK2");
  });
});

describe("three sites (Phase 7 done-when 2)", () => {
  it("issues one bulk purchase across three sites at the moving average, adding up exactly", async () => {
    const purchase = fixture.movements[0]!;
    await runMutation(ctxOf(ops, "ops_manager"), recordMovementSpec, {
      storeId,
      itemId: bleachId,
      kind: "purchase",
      quantity: "30",
      total: "45,000.01",
      movementDate: today,
      supplier: "Lagos Chemicals",
    });
    expect(await position(storeId, bleachId)).toEqual({
      qty: purchase.qtyMilli,
      value: purchase.totalKobo,
    });
    const values: string[] = [];
    const after: { qtyMilli: string; valueKobo: string }[] = [];
    for (const m of fixture.movements.slice(1)) {
      // The keeper issues from the store they keep.
      const saved = await runMutation(ctxOf(keeper, "line_manager"), recordMovementSpec, {
        storeId,
        itemId: bleachId,
        kind: "issue",
        quantity: (Number(m.qtyMilli) / 1000).toString(),
        siteId: siteIds.get(m.site!),
        movementDate: today,
      });
      values.push(saved.valueKobo);
      const p = await position(storeId, bleachId);
      after.push({ qtyMilli: p.qty, valueKobo: p.value });
    }
    expect(values).toEqual(expected.issues.map((i) => i.valueKobo));
    expect(after).toEqual(expected.afterEachIssue);
    const { rows } = await db.query<{ site: string; qty: string; value: string }>(
      `select s.name as site, (-m.qty_milli)::text as qty, (-m.value_kobo)::text as value
       from public.stock_movements m join public.sites s on s.id = m.site_id
       where m.store_id = $1 and m.kind = 'issue' order by m.created_at`,
      [storeId],
    );
    expect(rows.map((r) => ({ site: r.site, qtyMilli: r.qty, valueKobo: r.value }))).toEqual(
      expected.issues,
    );
    const onHand = await loadOnHand(keeper.client, owner.orgId);
    const bleach = onHand.find((r) => r.storeId === storeId && r.itemId === bleachId)!;
    expect(bleach.qtyMilli.toString()).toBe(expected.onHand.qtyMilli);
    expect(bleach.valueKobo.toString()).toBe(expected.onHand.valueKobo);
  });
});

describe("below zero", () => {
  it("refuses an issue below zero unless a manager overrides with a reason", async () => {
    expect((await moveRpc(keeper)).error?.code).toBe("MLSK3");
    expect((await moveRpc(keeper, { p_override: true, p_reason: "Urgent" })).error?.code).toBe(
      "MLSK4",
    );
    expect((await moveRpc(ops, { p_override: true })).error?.code).toBe("22023");
    const ok = await moveRpc(ops, { p_override: true, p_reason: "Client emergency spill" });
    expect(ok.error).toBeNull();
    const { rows } = await db.query<{ override: boolean; qty: string }>(
      `select below_zero_override as override, qty_milli::text as qty
       from public.stock_movements where id = $1`,
      [(ok.data as { id: string }).id],
    );
    expect(rows[0]).toEqual({ override: true, qty: "-1000" });
  });
});

describe("who moves and reads", () => {
  it("lets a keeper move only their own store, and Finance and admin only read", async () => {
    await runMutation(ctxOf(owner, "owner"), recordMovementSpec, {
      storeId: otherStoreId,
      itemId: bleachId,
      kind: "purchase",
      quantity: "10",
      total: "15000",
      movementDate: today,
    });
    expect((await moveRpc(keeper, { p_store_id: otherStoreId })).error?.code).toBe(DENIED);
    expect((await moveRpc(finance, { p_store_id: otherStoreId })).error?.code).toBe(DENIED);
    expect((await moveRpc(lineManager, { p_store_id: otherStoreId })).error?.code).toBe(DENIED);
    expect((await moveRpc(other, { p_store_id: otherStoreId })).error?.code).toBe(DENIED);

    for (const user of [owner, ops, finance, companyAdmin]) {
      const { data } = await user.client
        .from("stores")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect((data ?? []).length).toBe(2);
    }
    const kept = await keeper.client.from("stores").select("id").eq("organisation_id", owner.orgId);
    expect(kept.data?.map((s) => s.id)).toEqual([storeId]);
    const keptMoves = await keeper.client
      .from("stock_movements")
      .select("store_id")
      .eq("organisation_id", owner.orgId);
    expect(new Set(keptMoves.data?.map((m) => m.store_id))).toEqual(new Set([storeId]));
    for (const user of [hr, lineManager, other]) {
      for (const table of ["stores", "items", "stock_movements"] as const) {
        const { data } = await user.client
          .from(table)
          .select("id")
          .eq("organisation_id", owner.orgId);
        expect(data ?? [], table).toEqual([]);
      }
    }
  });

  it("keeps movements, counts and lines as written, even for the table owner", async () => {
    const { rows } = await db.query<{ id: string }>(
      `select id::text from public.stock_movements where store_id = $1 limit 1`,
      [storeId],
    );
    const id = rows[0]!.id;
    expect(
      await dbCode(`update public.stock_movements set value_kobo = 0 where id = $1`, [id]),
    ).toBe("MLSK1");
    expect(await dbCode(`delete from public.stock_movements where id = $1`, [id])).toBe("MLSK1");
    expect(
      (await ops.client.from("stock_movements").update({ reason: "x" }).eq("id", id)).error?.code,
    ).toBe(DENIED);
    expect(
      (
        await ops.client.from("stores").insert({
          organisation_id: owner.orgId,
          name: "Direct",
          site_id: officeId,
        })
      ).error?.code,
    ).toBe(DENIED);
    const audit = await db.query<{ actor: string }>(
      `select actor_id::text as actor from public.audit_log
       where entity = 'stock_movements' and entity_id = $1 and action = 'stock_movements.insert'`,
      [id],
    );
    expect(audit.rows.length).toBe(1);
  });
});

describe("transfers and counts", () => {
  it("moves a transfer as one out and one in of the same value", async () => {
    const saved = await runMutation(ctxOf(ops, "ops_manager"), recordMovementSpec, {
      storeId: otherStoreId,
      itemId: bleachId,
      kind: "transfer",
      quantity: "3",
      toStoreId: storeId,
      movementDate: today,
    });
    const { rows } = await db.query<{ kind: string; qty: string; value: string; t: string }>(
      `select kind, qty_milli::text as qty, value_kobo::text as value, transfer_id::text as t
       from public.stock_movements
       where transfer_id = (select transfer_id from public.stock_movements where id = $1)
       order by kind`,
      [saved.id],
    );
    expect(rows.map((r) => [r.kind, r.qty, r.value])).toEqual([
      ["transfer_in", "3000", "450000"],
      ["transfer_out", "-3000", "-450000"],
    ]);
  });

  it("posts each difference of a count as an adjustment, and a count of 0 takes the value off", async () => {
    // The head office store holds 2 L now (-1 L overridden, +3 L transferred in).
    const before = await position(storeId, bleachId);
    expect(before.qty).toBe("2000");
    // Review M2: a count opened before a movement is refused, never adjusted against it.
    await expect(
      runMutation(ctxOf(keeper, "line_manager"), postCountSpec, {
        storeId,
        countedOn: today,
        lines: [{ itemId: bleachId, expected: "-1000", counted: "0" }],
      }),
    ).rejects.toThrow(/Stock moved since this count was opened/);
    expect(await position(storeId, bleachId)).toEqual(before);
    const counted = await runMutation(ctxOf(keeper, "line_manager"), postCountSpec, {
      storeId,
      countedOn: today,
      note: "Month-end count",
      lines: [{ itemId: bleachId, expected: "2000", counted: "0" }],
    });
    expect(counted.adjusted).toBe(1);
    expect(await position(storeId, bleachId)).toEqual({ qty: "0", value: "0" });
    const lines = await db.query<{ expected: string; counted: string }>(
      `select expected_qty_milli::text as expected, counted_qty_milli::text as counted
       from public.stock_count_lines where count_id = $1`,
      [counted.id],
    );
    expect(lines.rows).toEqual([{ expected: "2000", counted: "0" }]);
    const adj = await db.query<{ reason: string }>(
      `select reason from public.stock_movements where count_id = $1 and kind = 'adjustment'`,
      [counted.id],
    );
    expect(adj.rows[0]!.reason).toMatch(/^Stock count on .*: Month-end count$/);
    expect(
      (
        await keeper.client.rpc("post_stock_count", {
          p_organisation_id: owner.orgId,
          p_store_id: storeId,
          p_counted_on: today,
          p_lines: [
            { item_id: bleachId, expected_qty_milli: "0", counted_qty_milli: "1" },
            { item_id: bleachId, expected_qty_milli: "0", counted_qty_milli: "2" },
          ],
        })
      ).error?.code,
    ).toBe("MLSKA");
    expect(
      (
        await keeper.client.rpc("post_stock_count", {
          p_organisation_id: owner.orgId,
          p_store_id: storeId,
          p_counted_on: today,
          p_lines: [{ item_id: bleachId, expected_qty_milli: "5000", counted_qty_milli: "1" }],
        })
      ).error?.code,
    ).toBe("MLSKA");
    expect(
      await dbCode(
        `update public.stock_count_lines set counted_qty_milli = 5 where count_id = $1`,
        [counted.id],
      ),
    ).toBe("MLSK1");
  });
});

describe("equipment", () => {
  it("sends equipment above N100,000 a unit to costs as a 12-month spread", async () => {
    await ops.client.rpc("seed_cost_categories", { p_organisation_id: owner.orgId });
    const { data: cats } = await ops.client
      .from("cost_categories")
      .select("id, name")
      .eq("organisation_id", owner.orgId);
    const equipmentCategory = cats!.find((c) => c.name === "Cleaning equipment")!.id;
    const { data: scrub } = await ops.client
      .from("items")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("name", "Floor scrubbers")
      .single();
    const scrubberId = scrub!.id;
    await runMutation(ctxOf(ops, "ops_manager"), recordMovementSpec, {
      storeId,
      itemId: scrubberId,
      kind: "purchase",
      quantity: "2",
      total: "500,000",
      movementDate: today,
    });
    const issue = (user: TestUser) => moveRpc(user, { p_item_id: scrubberId, p_qty_milli: "1000" });
    expect((await issue(keeper)).error?.code).toBe("MLSK5");
    expect((await issue(ops)).error?.code).toBe("MLSK6");
    await runMutation(ctxOf(ops, "ops_manager"), saveItemSpec, {
      itemId: scrubberId,
      categoryId: equipmentCategory,
    });
    const ok = await issue(ops);
    expect(ok.error).toBeNull();
    const costEntryId = (ok.data as { cost_entry_id?: string }).cost_entry_id;
    expect(costEntryId).toBeTruthy();
    const { rows } = await db.query<{
      amount: string;
      schedule: string;
      months: number;
      site: string;
    }>(
      `select amount_kobo::text as amount, schedule, spread_months as months, site_id::text as site
       from public.cost_entries where id = $1`,
      [costEntryId],
    );
    expect(rows[0]).toEqual({
      amount: "25000000",
      schedule: "spread",
      months: 12,
      site: siteIds.get("Apapa Warehouse 1"),
    });
    expect(await position(storeId, scrubberId)).toEqual({ qty: "1000", value: "25000000" });

    // Review M1: while its cost stands, the scrubber never comes back as stock (counted twice).
    const back = () =>
      moveRpc(ops, { p_item_id: scrubberId, p_kind: "return", p_qty_milli: "1000" });
    const refused = await back();
    expect(refused.error?.code).toBe("MLSKB");
    expect(refused.error?.message).toMatch(/Reverse its cost entry on Costs/);
    expect(await position(storeId, scrubberId)).toEqual({ qty: "1000", value: "25000000" });
    const reversed = await ops.client.rpc("reverse_cost_entry", {
      p_organisation_id: owner.orgId,
      p_entry_id: costEntryId!,
      p_reason: "Scrubber came back to the store",
    });
    expect(reversed.error).toBeNull();
    expect((await back()).error).toBeNull();
    expect(await position(storeId, scrubberId)).toEqual({ qty: "2000", value: "50000000" });
  });
});

describe("areas (CR.4)", () => {
  it("refuses a custom role that hides Stores, and shows it nothing", async () => {
    const areas = [
      "roster",
      "attendance",
      "timesheets",
      "people",
      "team",
      "leave",
      "payroll",
      "clients",
      "projects",
      "unbilled",
      "invoices",
      "collections",
      "revenue",
      "costs",
      "settings",
    ];
    const made = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "Operations without stores",
      p_packs: ["ops_manager"],
      p_areas: areas,
    });
    expect(made.error).toBeNull();
    const user = await createTestUser("stock-custom");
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
    expect(
      (await moveRpc(user, { p_kind: "purchase", p_site_id: undefined, p_total_kobo: "100" })).error
        ?.code,
    ).toBe("MLAR1");
    for (const table of ["stores", "items", "stock_movements"] as const) {
      const { data } = await user.client
        .from(table)
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(data ?? [], table).toEqual([]);
    }
  });
});
