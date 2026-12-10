/**
 * Slice 7.0: labour cost by site (docs/PHASE_7.md "What 7.0 built") against the real database.
 * - `private.labour_cost_split` gives exactly what src/lib/revenue/labour.ts gives on the shared
 *   fixture fixtures/revenue/labour-split.json (tests/unit/revenue/labour.test.ts runs the TS).
 * - `labour_cost_lines`: a released run's payslips come back as actual cost that adds up to the
 *   run's employer cost to the kobo (no approved days: one unallocated bucket in the month the
 *   period ends); owner and Finance read it; admin, ops_manager and line_manager are refused, and
 *   another company's owner never reads it; a range over a year is refused.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import fixture from "../../fixtures/revenue/labour-split.json";
import type { Database } from "@/types/db";

import { releasedRun } from "./helpers/payout-matches";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";

let admin: Client;
let db: pg.Client;

async function addMember(user: TestUser, role: Role, orgId: string) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

describe("labour_cost_split agrees with labour.ts", () => {
  it.each(fixture.cases.map((c) => [c.name, c] as const))("%s", async (_name, c) => {
    const { rows } = await db.query<{
      month: string;
      bucket: string;
      siteId: string | null;
      contractId: string | null;
      minutes: number;
      costKobo: string;
    }>(
      `select month::text as month, bucket, site_id::text as "siteId",
         contract_id::text as "contractId", minutes::integer as minutes,
         cost_kobo::text as "costKobo"
       from private.labour_cost_split($1::bigint, $2::date, $3::jsonb)`,
      [c.costKobo, c.fallbackMonth, JSON.stringify(c.lines)],
    );
    expect(rows).toEqual(c.expected);
  });
});

describe("labour_cost_lines", () => {
  let owner: TenantUser;
  let finance: TestUser;
  let runId: string;
  let employerCost: bigint;

  beforeAll(async () => {
    owner = await createTenantUser("labour-owner", "Labour Cost Org");
    finance = await createTestUser("labour-fin");
    await addMember(finance, "finance", owner.orgId);
    const run = await releasedRun(admin, owner, finance, { count: 2 });
    runId = run.runId;
    const { data, error } = await admin
      .from("payroll_runs")
      .select("employer_cost_kobo::text, status")
      .eq("id", runId)
      .single();
    expect(error).toBeNull();
    expect(data?.status).toBe("released");
    employerCost = BigInt(data?.employer_cost_kobo ?? "0");
    expect(employerCost > 0n).toBe(true);
  });

  const read = (client: Client, orgId: string, from = "2026-09-01", to = "2026-10-31") =>
    client.rpc("labour_cost_lines", { p_organisation_id: orgId, p_from: from, p_to: to });

  it("gives the owner the released run as actual cost, to the kobo", async () => {
    const { data, error } = await read(owner.client, owner.orgId);
    expect(error).toBeNull();
    const actual = (data ?? []).filter((r) => r.basis === "actual" && r.run_id === runId);
    expect(actual.length).toBe(2);
    for (const r of actual) {
      expect(r).toMatchObject({
        bucket: "unallocated",
        site_id: null,
        contract_id: null,
        month: "2026-10-01",
        approved_minutes: 0,
        currency: "NGN",
      });
    }
    const total = actual.reduce((sum, r) => sum + BigInt(r.cost_kobo ?? 0), 0n);
    expect(total).toBe(employerCost);
  });

  it("leaves months outside the range out", async () => {
    const { data, error } = await read(owner.client, owner.orgId, "2026-11-01", "2026-11-30");
    expect(error).toBeNull();
    expect((data ?? []).filter((r) => r.run_id === runId)).toEqual([]);
  });

  it("lets Finance read it", async () => {
    const { data, error } = await read(finance.client, owner.orgId);
    expect(error).toBeNull();
    expect((data ?? []).filter((r) => r.basis === "actual").length).toBe(2);
  });

  it.each(["admin", "ops_manager", "line_manager"] as const)("refuses %s", async (role) => {
    const user = await createTestUser(`labour-${role}`);
    await addMember(user, role, owner.orgId);
    const { data, error } = await read(user.client, owner.orgId);
    expect(data).toBeNull();
    expect(error?.code).toBe(DENIED);
  });

  it("never lets another company read it", async () => {
    const other = await createTenantUser("labour-other", "Labour Other Org");
    const { data, error } = await read(other.client, owner.orgId);
    expect(data).toBeNull();
    expect(error?.code).toBe(DENIED);
    const own = await read(other.client, other.orgId);
    expect(own.error).toBeNull();
    expect(own.data ?? []).toEqual([]);
  });

  it("refuses anonymous callers and a range over a year", async () => {
    const anon = await read(anonClient(), owner.orgId);
    expect(anon.data).toBeNull();
    expect(anon.error).not.toBeNull();
    const long = await read(owner.client, owner.orgId, "2025-01-01", "2026-10-31");
    expect(long.error?.code).toBe("22023");
  });
});
