/**
 * Slice AP.1 (re-review L3): after a right code, a planted join cookie never stops an admin from
 * signing in. The cookie is deleted either way; an invite is tried only for a login that isn't an
 * admin yet, and its refusal is shown only to that person.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { refusalText } from "@/lib/refusals";

const TOKEN = "Qm9vdHN0cmFwVG9rZW5fZm9yX3Rlc3RzX29ubHlfNDM";

const h = vi.hoisted(() => ({
  calls: [] as string[],
  deleted: [] as unknown[],
  me: "owner" as string | null,
  acceptError: null as { code: string } | null,
  state: { kind: "needs_code", userId: "u", role: "owner", hasFactor: true } as unknown,
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (name === "ml_admin_join" ? { value: TOKEN } : undefined),
    delete: (opts: unknown) => h.deleted.push(opts),
    set: () => undefined,
  })),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/server/admin/session", () => ({
  loadAdminState: vi.fn(async () => h.state),
  requireAdmin: vi.fn(),
  hasVerifiedTotp: vi.fn(async () => true),
}));
vi.mock("@/server/admin/mfa-locks", () => ({ sendMfaLockNotices: vi.fn() }));
vi.mock("@/server/admin/invites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/admin/invites")>()),
  lookupAdminInvite: vi.fn(async () => ({ email: "x@example.test", role: "support" })),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: vi.fn(async () => ({
    rpc: async (name: string) => {
      h.calls.push(name);
      if (name === "platform_admin_me") return { data: h.me, error: null };
      if (name === "platform_admin_mfa_locked") return { data: false, error: null };
      if (name === "platform_admin_invite_accept") return { data: "support", error: h.acceptError };
      return { data: null, error: null };
    },
    auth: {
      mfa: {
        listFactors: async () => ({ data: { totp: [{ id: "f", status: "verified" }] } }),
        challengeAndVerify: async () => ({ error: null }),
      },
      signOut: async () => ({ error: null }),
    },
  })),
}));

async function verify() {
  const { verifyTotpAction } = await import("@/server/admin/actions");
  const form = new FormData();
  form.set("code", "123456");
  return verifyTotpAction(null, form);
}

beforeEach(() => {
  h.calls = [];
  h.deleted = [];
  h.acceptError = null;
});

describe("after the code step", () => {
  it("an admin with a planted join cookie goes to the portal; no invite is tried", async () => {
    h.me = "owner";
    h.state = { kind: "needs_code", userId: "u", role: "owner", hasFactor: true };
    await expect(verify()).rejects.toThrow("redirect:/admin");
    expect(h.calls).not.toContain("platform_admin_invite_accept");
    expect(h.calls).toContain("platform_admin_record_sign_in");
    expect(h.deleted).toHaveLength(1);
  });

  it("a person joining accepts the invite, and sees its refusal", async () => {
    h.me = null;
    h.state = { kind: "not_admin", userId: "u" };
    h.acceptError = { code: "MLPAF" };
    const result = await verify();
    expect(h.calls).toContain("platform_admin_invite_accept");
    expect(result?.formError).toBe(refusalText("MLPAF"));
    expect(h.deleted).toHaveLength(1);
  });
});
