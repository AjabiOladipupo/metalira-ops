/**
 * Slice 11.15 security review: the two activation loaders fail soft. A missing function (the app is
 * deployed before the migration), an error or an unexpected shape gives null, never a thrown error,
 * and only the error code is logged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

let rpc: () => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({ rpc: () => rpc() }),
}));

import { loadActivationFunnel, loadCompanyActivation } from "@/server/admin/activation";

const ORG = "11111111-1111-4111-8111-111111111111";

describe("activation loaders fail soft", () => {
  let logged: unknown[][];
  beforeEach(() => {
    logged = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("returns null when the function is not in the database yet", async () => {
    rpc = async () => ({
      data: null,
      error: { code: "PGRST202", message: "Could not find the function secret detail" },
    });
    expect(await loadActivationFunnel()).toBeNull();
    expect(await loadCompanyActivation(ORG)).toBeNull();
    expect(JSON.stringify(logged)).toContain("PGRST202");
    expect(JSON.stringify(logged)).not.toContain("secret detail");
  });

  it("returns null when the call itself throws", async () => {
    rpc = async () => {
      throw new Error("network down");
    };
    expect(await loadActivationFunnel()).toBeNull();
    expect(await loadCompanyActivation(ORG)).toBeNull();
    expect(JSON.stringify(logged)).not.toContain("network down");
  });

  it("returns null for an answer of the wrong shape", async () => {
    rpc = async () => ({ data: { today: "not a date" }, error: null });
    expect(await loadActivationFunnel()).toBeNull();
    expect(await loadCompanyActivation(ORG)).toBeNull();
  });

  it("returns null without a log line for a refused or unknown company", async () => {
    for (const code of ["MLPAC", "MLPAI"]) {
      rpc = async () => ({ data: null, error: { code } });
      expect(await loadCompanyActivation(ORG)).toBeNull();
    }
    expect(logged).toHaveLength(0);
  });

  it("still returns a good answer", async () => {
    rpc = async () => ({ data: { today: "2026-12-21", cohorts: [] }, error: null });
    expect(await loadActivationFunnel()).toEqual({ today: "2026-12-21", cohorts: [] });
  });
});
