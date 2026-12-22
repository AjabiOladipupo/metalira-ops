/**
 * Slice 9.0 (security review M3): getSession() asks the Auth server (getUser), which refuses an
 * access token whose session was revoked (signed out everywhere, as FP.3's cancel link does), so
 * a revoked session finds nobody even before its JWT expires. tests/rls/security-hardening.test.ts
 * shows the Auth server's refusal and the database's (session_trusted) against the real stack.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const server = vi.hoisted(() => ({
  client: null as unknown,
  memberships: 0,
  /** The memberships read back, and the company the request says it was made for (13.15). */
  rows: [] as unknown[],
  madeFor: null as string | null,
}));

vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
  headers: vi.fn(async () => new Headers(server.madeFor ? { "x-mo-company": server.madeFor } : {})),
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
      return Promise.resolve({ data: server.rows, error: null }).then(resolve);
    },
  };
  return { auth: { getUser }, from: () => builder, rpc: async () => ({ data: [], error: null }) };
}

beforeEach(() => {
  vi.resetModules();
  server.memberships = 0;
  server.rows = [];
  server.madeFor = null;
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

describe("getSession and a request made for another company (slice 13.15)", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  const sessionFor = async (madeFor: string | null) => {
    server.client = fakeClient(async () => ({
      data: { user: { id: USER, email: "owner@example.test" } },
      error: null,
    }));
    server.rows = [
      {
        organisation_id: A,
        role: "owner",
        packs: ["owner"],
        custom_role_id: null,
        worker_id: null,
        organisations: { name: "Alpha", modules_locked: [] },
      },
    ];
    server.madeFor = madeFor;
    const { getSession } = await import("@/server/identity/session");
    return getSession();
  };

  it("gives it no company, so nothing can be saved in the active one", async () => {
    const session = await sessionFor(B);
    expect(session?.active).toBeNull();
    expect(session?.madeForAnotherCompany).toBe(true);
  });

  it("makes every mutate() refuse it in plain words, before the change", async () => {
    await sessionFor(B);
    const { mutate } = await import("@/server/identity/mutate");
    const run = vi.fn();
    await expect(
      mutate({ roles: ["owner"], area: null, schema: z.object({}), run }, {}),
    ).rejects.toMatchObject({
      name: "MutationError",
      code: "invalid",
      message: expect.stringContaining("Nothing was saved."),
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses a save pressed while a switch is running, but not the switch itself", async () => {
    const session = await sessionFor("none");
    expect(session?.active).toBeNull();
    // switchOrganisation() and /app/switch-company choose from these; signing out reads neither.
    expect(session?.managerMemberships.map((m) => m.organisationId)).toEqual([A]);
  });

  it("runs one made for the active company, and one that names none", async () => {
    expect((await sessionFor(A))?.active?.organisationId).toBe(A);
    expect((await sessionFor(null))?.active?.organisationId).toBe(A);
  });
});
