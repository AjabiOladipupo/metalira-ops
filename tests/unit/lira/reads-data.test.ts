/**
 * Lira's own counts (L2.3): the bank-detail change count leaves out changes the person raised and
 * changes to their own bank details, as the approvals screen does (bank-changes.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { countPendingRequests, notInFilter } from "@/server/lira/reads/data";
import type { Database } from "@/types/db";

const ORG = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000002";
const OWN_WORKER = "00000000-0000-4000-8000-0000000000a1";

type Call = { table: string; method: string; args: unknown[] };

/** A recording stand-in for the Supabase query builder: each table resolves to a fixed result. */
function fakeClient(results: Record<string, unknown>) {
  const calls: Call[] = [];
  const builder = (table: string) => {
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "eq", "neq", "not"]) {
      chain[method] = (...args: unknown[]) => {
        calls.push({ table, method, args });
        return chain;
      };
    }
    chain.then = (resolve: (v: unknown) => unknown) => resolve(results[table]);
    return chain;
  };
  const client = { from: (table: string) => builder(table) };
  return { client: client as unknown as SupabaseClient<Database>, calls };
}

describe("countPendingRequests: bank detail changes", () => {
  it("leaves out changes to the person's own bank details and ones they raised", async () => {
    const { client, calls } = fakeClient({
      memberships: { data: [{ worker_id: OWN_WORKER }, { worker_id: null }], error: null },
      bank_detail_changes: { count: 3, error: null },
    });
    const n = await countPendingRequests(client, ORG, USER, "bank_detail_change");
    expect(n).toBe(3);
    const onChanges = calls.filter((c) => c.table === "bank_detail_changes");
    expect(onChanges).toContainEqual({
      table: "bank_detail_changes",
      method: "neq",
      args: ["requested_by", USER],
    });
    expect(onChanges).toContainEqual({
      table: "bank_detail_changes",
      method: "not",
      args: ["worker_id", "in", `(${OWN_WORKER})`],
    });
    expect(calls).toContainEqual({ table: "memberships", method: "eq", args: ["user_id", USER] });
  });

  it("adds no worker filter when the person has no worker record", async () => {
    const { client, calls } = fakeClient({
      memberships: { data: [{ worker_id: null }], error: null },
      bank_detail_changes: { count: 2, error: null },
    });
    expect(await countPendingRequests(client, ORG, USER, "bank_detail_change")).toBe(2);
    expect(calls.some((c) => c.method === "not")).toBe(false);
  });

  it("refuses to count when the person's own records can't be read", async () => {
    const { client } = fakeClient({
      memberships: { data: null, error: { code: "42501" } },
      bank_detail_changes: { count: 2, error: null },
    });
    await expect(countPendingRequests(client, ORG, USER, "bank_detail_change")).rejects.toThrow(
      /Could not read your own records/,
    );
  });
});

describe("notInFilter", () => {
  it("lists ids and drops anything that isn't an id", () => {
    expect(notInFilter([OWN_WORKER, "x),(y"])).toBe(`(${OWN_WORKER})`);
    expect(notInFilter([])).toBeNull();
  });
});
