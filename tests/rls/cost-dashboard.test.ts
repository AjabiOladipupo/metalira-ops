/**
 * Slice 13.12, the Costs dashboard, against the real database:
 * - every cost, site and name is read past 1,000 rows, and direct plus overheads is the total;
 * - "To rebill" is `rebillable_cost_inputs` for the month: billing roles that show Ready to bill or
 *   Invoices read it, a role hiding both doesn't, and it is gone while Clients and billing is off;
 * - a role showing Costs alone can't tell an office from a client's site, so it gets no split;
 * - another company reads nothing.
 * "How this fits Money overview" is checked to the kobo in tests/rls/margins.test.ts, on the October
 * fixture's released pay, stock and costs.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BILLING_AREAS, accessFromRole } from "@/lib/access";
import { sumKobo } from "@/lib/money";
import {
  costCards,
  filterCostLines,
  notAtASite,
  toRebill,
  type CostFilter,
} from "@/lib/revenue/cost-dashboard";
import { loadRebillInputs } from "@/server/business/invoicing/rebill";
import { runMutation } from "@/server/identity/mutate";
import { loadCostNames, loadWaitingToRebill } from "@/server/revenue/cost-dashboard";
import {
  loadCostLines,
  logCostSpec,
  reverseCostSpec,
  seedCostCategoriesSpec,
} from "@/server/revenue/costs";
import type { Database } from "@/types/db";

import { seedGoldenUnbilled, type GoldenUnbilled } from "./helpers/unbilled";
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

const OCT = "2026-10-01";
const NOV = "2026-11-01";
const TODAY = "2026-10-31";
const ALL: CostFilter = { siteId: null, categoryId: null, tag: null, rebillable: null };
const MANY = 1_050;

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let ops: TestUser;
let companyAdmin: TestUser;
let seed: GoldenUnbilled;
let office = "";
let direct = "";
let overhead = "";

async function addMember(user: TestUser, role: Role) {
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

/** A member holding a new custom role with Finance's pack, showing only `areas`. */
async function customMember(name: string, areas: string[]): Promise<TestUser> {
  const made = await owner.client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: name,
    p_packs: ["finance"],
    p_areas: areas,
  });
  expect(made.error).toBeNull();
  const user = await createTestUser(`cd-${name.toLowerCase().replace(/[^a-z]+/g, "-")}`);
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

const log = async (over: Record<string, string>) =>
  (
    await runMutation(
      {
        supabase: finance.client,
        userId: finance.id,
        organisationId: owner.orgId,
        role: "finance",
      },
      logCostSpec,
      {
        categoryId: direct,
        amount: "30,000.01",
        entryDate: "2026-10-14",
        schedule: "one_off",
        tagKind: "site",
        tagId: seed.coastline.siteId,
        description: "Radio repair at the gate",
        ...over,
      },
    )
  ).id;

const october = (client: Client) => loadCostLines(client, owner.orgId, { from: OCT, to: OCT });

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("cd-owner", "Cost Dashboard Org");
  other = await createTenantUser("cd-other", "Other Cost Dashboard Org");
  finance = await createTestUser("cd-fin");
  ops = await createTestUser("cd-ops");
  companyAdmin = await createTestUser("cd-admin");
  await addMember(finance, "finance");
  await addMember(ops, "ops_manager");
  await addMember(companyAdmin, "admin");
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  await db.query(`update public.organisations set industry = 'cleaning' where id = $1`, [
    owner.orgId,
  ]);
  const { rows } = await db.query<{ id: string }>(
    `select id::text from public.sites where organisation_id = $1 and kind = 'office' limit 1`,
    [owner.orgId],
  );
  office = rows[0]!.id;
  await runMutation(
    { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
    seedCostCategoriesSpec,
    {},
  );
  const { data } = await owner.client
    .from("cost_categories")
    .select("id, name, kind")
    .eq("organisation_id", owner.orgId);
  direct = data!.find((c) => c.kind === "direct")!.id;
  overhead = data!.find((c) => c.kind === "overhead")!.id;

  await log({ rebillable: "on" });
  // A spread is waiting to be billed whole, while October's logged cost is its first month.
  await log({
    rebillable: "on",
    amount: "120,000",
    schedule: "spread",
    spreadMonths: "12",
    tagKind: "client",
    tagId: seed.coastline.clientId,
    description: "Gate repairs over the year",
  });
  await log({ amount: "7,500.50", tagId: office, description: "Printer for the office" });
  await log({
    categoryId: overhead,
    amount: "50,000",
    tagKind: "overhead",
    tagId: "",
    description: "Diesel for the generator",
  });
  const twice = await log({ rebillable: "on", description: "Logged twice" });
  await runMutation(
    { supabase: finance.client, userId: finance.id, organisationId: owner.orgId, role: "finance" },
    reverseCostSpec,
    { entryId: twice, reason: "Logged twice" },
  );

  // More sites and costs than one answer of the API holds: 1 kobo each, half of them at new offices.
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  await db.query(
    `insert into public.sites (id, organisation_id, client_id, kind, name)
     select gen_random_uuid(), $1, case when n % 2 = 0 then $2::uuid end,
       case when n % 2 = 0 then 'client' else 'office' end, 'Many ' || n
     from generate_series(1, $3::int) n`,
    [owner.orgId, seed.coastline.clientId, MANY],
  );
  await db.query(
    `insert into public.cost_entries (organisation_id, category_id, amount_kobo, entry_date,
       schedule, start_month, tag_kind, site_id, description, created_by)
     select $1, $2, 1, '2026-10-02', 'one_off', '2026-10-01', 'site', s.id, 'Small cost', $3
     from public.sites s where s.organisation_id = $1 and s.name like 'Many %'`,
    [owner.orgId, direct, owner.id],
  );
  await db.query("commit");
}, 300_000);

afterAll(async () => {
  await db?.end();
});

describe("the figures", () => {
  it("reads past 1,000 costs and sites, and splits every kobo", async () => {
    for (const user of [owner, finance, ops, companyAdmin]) {
      const [{ lines }, names] = await Promise.all([
        october(user.client),
        loadCostNames(user.client, owner.orgId),
      ]);
      const small = BigInt(MANY);
      const cards = costCards(lines, names.sites);
      expect(names.sites.size).toBeGreaterThan(MANY);
      expect(cards).toEqual({
        total: 3_000_001n + 1_000_000n + 750_050n + 5_000_000n + small,
        direct: 3_000_001n + 1_000_000n + small / 2n,
        overheads: 750_050n + 5_000_000n + small / 2n,
        atOffices: 750_050n + small / 2n,
      });
      expect(cards.direct! + cards.overheads!).toBe(cards.total);

      const atOffice = { ...ALL, siteId: office };
      expect(costCards(filterCostLines(lines, atOffice), names.sites)).toMatchObject({
        direct: 0n,
        overheads: 750_050n,
      });
      expect(notAtASite(lines, atOffice)).toEqual({ total: 6_000_000n, overheads: 5_000_000n });
    }
  });

  it("gives a role showing only Costs the total, never a guessed split", async () => {
    const user = await customMember("Costs alone", ["costs"]);
    const [{ lines }, names] = await Promise.all([
      october(user.client),
      loadCostNames(user.client, owner.orgId),
    ]);
    expect(names.sites.size).toBe(0);
    expect(costCards(lines, names.sites)).toEqual({
      total: 9_750_051n + BigInt(MANY),
      direct: null,
      overheads: null,
      atOffices: null,
    });
  });

  it("reads nothing of another company's", async () => {
    expect((await october(other.client)).lines).toEqual([]);
    expect((await loadCostNames(other.client, owner.orgId)).sites.size).toBe(0);
  });
});

describe("to rebill", () => {
  it("equals 7.4's waiting list for the month, whole costs before markup", async () => {
    const { entries } = await october(finance.client);
    const byId = new Map(entries.map((e) => [e.id, e]));
    for (const [user, role] of [
      [owner, "owner"],
      [finance, "finance"],
      [ops, "ops_manager"],
      [companyAdmin, "admin"],
    ] as const) {
      const access = accessFromRole(role);
      const waiting = await loadWaitingToRebill(user.client, owner.orgId, access, OCT, TODAY);
      if (waiting.state !== "read") throw new Error(`${role}: ${waiting.state}`);
      const list = await loadRebillInputs(user.client, owner.orgId, { upTo: TODAY });
      const month = list.costs.filter((c) => (c.costMonth ?? c.itemDate).startsWith("2026-10"));
      expect(toRebill(waiting.costs, byId, OCT, ALL).total, role).toBe(
        sumKobo(month.map((c) => c.costKobo)),
      );
      // The reversed cost is gone, and the spread waits whole.
      expect(toRebill(waiting.costs, byId, OCT, ALL)).toEqual({
        total: 3_000_001n + 12_000_000n,
        materials: 0n,
        materialsLeftOut: 0n,
        notAtASite: 0n,
      });
      expect(waiting.storesHidden).toBe(false);
      expect(
        toRebill(waiting.costs, byId, OCT, { ...ALL, siteId: seed.coastline.siteId }),
      ).toMatchObject({ total: 3_000_001n, notAtASite: 12_000_000n });
    }
  });

  it("says when a role hiding Stores may be missing materials (review L2)", async () => {
    const areas = ["clients", "unbilled", "costs"];
    const user = await customMember("Billing without stores", areas);
    const access = accessFromRole("custom", {
      role: { id: user.id, name: "Billing without stores" },
      packs: ["finance"],
      areas,
    });
    expect(await loadWaitingToRebill(user.client, owner.orgId, access, OCT, TODAY)).toMatchObject({
      state: "read",
      storesHidden: true,
    });
  });

  it("is not shown to a role hiding Ready to bill and Invoices, and off with billing", async () => {
    const user = await customMember("Costs and clients", ["clients", "costs"]);
    // The app's own check, and the database's when the app is asked with too much.
    const areas = accessFromRole("custom", {
      role: { id: user.id, name: "Costs and clients" },
      packs: ["finance"],
      areas: ["clients", "costs"],
    });
    expect(await loadWaitingToRebill(user.client, owner.orgId, areas, OCT, TODAY)).toEqual({
      state: "hidden",
    });
    expect(
      await loadWaitingToRebill(user.client, owner.orgId, accessFromRole("finance"), OCT, TODAY),
    ).toEqual({ state: "hidden" });
    expect(
      await loadWaitingToRebill(owner.client, owner.orgId, accessFromRole("owner"), NOV, TODAY),
    ).toEqual({ state: "future" });
    const off = accessFromRole("owner", undefined, [...BILLING_AREAS]);
    expect(await loadWaitingToRebill(owner.client, owner.orgId, off, OCT, TODAY)).toEqual({
      state: "off",
    });
  });
});
