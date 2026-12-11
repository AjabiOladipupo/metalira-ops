/**
 * Slice 9.0 (security review M3): getSession() asks the Auth server (getUser), which refuses an
 * access token whose session was revoked (signed out everywhere, as FP.3's cancel link does), so
 * a revoked session finds nobody even before its JWT expires. tests/rls/security-hardening.test.ts
 * shows the Auth server's refusal and the database's (session_trusted) against the real stack.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({ client: null as unknown, memberships: 0 }));

vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));
vi.mock("@/lib/supabase/env", () => ({
  getSupabasePublicEnv: () => ({ url: "http://localhost", publishableKey: "pk" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: vi.fn(async () => server.client),
}));

const USER = "a0000000-0000-4000-8000-000000000001";

function fakeClient(getUser: () => Promise<unknown>) {
  const builder = {
    select: () => builder,
    eq: () => builder,
    order: () => builder,
    maybeSingle: async () => ({ data: null, error: null }),
    then: (resolve: (r: unknown) => unknown) => {
      server.memberships += 1;
      return Promise.resolve({ data: [], error: null }).then(resolve);
    },
  };
  return { auth: { getUser }, from: () => builder, rpc: async () => ({ data: [], error: null }) };
}

beforeEach(() => {
  vi.resetModules();
  server.memberships = 0;
});

describe("getSession and a revoked session", () => {
  it("returns null when the Auth server says the session is gone, and reads nothing", async () => {
    server.client = fakeClient(async () => ({
      data: { user: null },
      error: Object.assign(new Error("Session from session_id claim in JWT does not exist"), {
        code: "session_not_found",
        status: 403,
      }),
    }));
    const { getSession } = await import("@/server/identity/session");
    expect(await getSession()).toBeNull();
    expect(server.memberships).toBe(0);
  });

  it("returns the user while the session is live", async () => {
    server.client = fakeClient(async () => ({
      data: { user: { id: USER, email: "owner@example.test" } },
      error: null,
    }));
    const { getSession } = await import("@/server/identity/session");
    const session = await getSession();
    expect(session?.user.id).toBe(USER);
  });
});
