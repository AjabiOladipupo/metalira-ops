/** Slice 2.2a (review N6): signing a letter counts its password tries apart from the sole owner's bank step. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const keys: string[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async (_fn: string, args: { p_key: string }) => {
      keys.push(args.p_key);
      // As the database counts: 5 a key.
      return { data: keys.filter((k) => k === args.p_key).length <= 5, error: null };
    },
  }),
}));

const { soloReauthAllowed } = await import("@/server/billing/solo-bank-change");

describe("password tries", () => {
  beforeEach(() => void (keys.length = 0));

  it("five letters signed leave the bank step its five, and the other way round", async () => {
    for (let i = 0; i < 5; i += 1) {
      expect(await soloReauthAllowed("user-1", "letter-sign")).toBe(true);
    }
    expect(await soloReauthAllowed("user-1", "letter-sign")).toBe(false);
    expect(await soloReauthAllowed("user-1")).toBe(true);
    expect(new Set(keys).size).toBe(2);
    // No user id in either.
    for (const k of keys) expect(k).toMatch(/^(letter-sign|solo-reauth):[0-9a-f]{64}$/);
  });

  it("the signing check uses its own count", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/server/identity/type-again.ts", "utf8")).toContain(
      'soloReauthAllowed(user.id, "letter-sign")',
    );
  });
});
