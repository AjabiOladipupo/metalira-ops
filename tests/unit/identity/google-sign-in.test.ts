/**
 * Slice GS.1, Sign in with Google (docs/GOOGLE_SIGN_IN.md): the pure decisions (src/lib/auth),
 * the server switch, the callback's landing with a mocked Supabase client, the start route and
 * the unlink refusal. The database's side (private.google_session_trusted, fresh password and the
 * admin portal never satisfied by Google) is in tests/rls/google-sign-in.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  invitePasswordStep,
  signedInWithEmailLink,
  signedInWithGoogle,
  signedInWithPassword,
} from "@/lib/auth/amr";
import {
  canUnlinkGoogle,
  googleErrorMessage,
  googleIdentitiesUsable,
  googleIdentityOf,
  googleIdentityUsable,
  googleLanding,
  googleSignInEnabled,
  googleStartHref,
  sameEmail,
  type GoogleLandingInput,
} from "@/lib/auth/google";
import { proxyDecision } from "@/lib/auth/routes";

const TOKEN = "a".repeat(64);
const OAUTH = [{ method: "oauth", timestamp: 1 }];

describe("amr: a Google session", () => {
  it("is a Google session with oauth and nothing but oauth or totp (review L4)", () => {
    expect(signedInWithGoogle(OAUTH)).toBe(true);
    expect(signedInWithGoogle([{ method: "oauth" }, { method: "totp" }])).toBe(true);
    expect(signedInWithGoogle([{ method: "totp" }])).toBe(false);
    expect(signedInWithGoogle([{ method: "oauth" }, { method: "password" }])).toBe(false);
    expect(signedInWithGoogle([{ method: "password" }])).toBe(false);
    expect(signedInWithGoogle([])).toBe(false);
    expect(signedInWithGoogle("oauth")).toBe(false);
    expect(signedInWithGoogle(undefined)).toBe(false);
  });

  it("is never a password sign-in and never an email-link session", () => {
    expect(signedInWithPassword(OAUTH)).toBe(false);
    expect(signedInWithEmailLink(OAUTH)).toBe(false);
    expect(signedInWithPassword([{ method: "password", timestamp: 1 }])).toBe(true);
  });

  it("accepts an invite with no password only from a Google session on a confirmed address", () => {
    const base = { fromEmailLink: false, confirmedAt: "2026-12-16T10:00:00Z", passwordSetAt: null };
    expect(invitePasswordStep({ ...base, fromGoogle: true })).toBe("ready");
    expect(invitePasswordStep({ ...base, fromGoogle: false })).toBe("use_email_link");
    expect(invitePasswordStep({ ...base, confirmedAt: null, fromGoogle: true })).toBe(
      "use_email_link",
    );
  });
});

describe("the switch", () => {
  it("is on only for exactly 'true'", () => {
    expect(googleSignInEnabled("true")).toBe(true);
    for (const value of [undefined, "", "1", "TRUE", "yes", " true"]) {
      expect(googleSignInEnabled(value)).toBe(false);
    }
  });

  it("honours the e2e cookie only on CI, with GOOGLE_SIGN_IN_TEST, never on Vercel", async () => {
    const { googleEnabled } = await import("@/server/identity/google");
    const ci = { GOOGLE_SIGN_IN_TEST: "1", CI: "true" } as unknown as NodeJS.ProcessEnv;
    expect(googleEnabled("on", ci)).toBe(true);
    expect(googleEnabled(undefined, ci)).toBe(false);
    expect(googleEnabled("on", { ...ci, VERCEL: "1" })).toBe(false);
    expect(googleEnabled("on", { GOOGLE_SIGN_IN_TEST: "1" } as unknown as NodeJS.ProcessEnv)).toBe(
      false,
    );
    expect(
      googleEnabled(null, { GOOGLE_SIGN_IN_ENABLED: "true" } as unknown as NodeJS.ProcessEnv),
    ).toBe(true);
    expect(googleEnabled(null, {} as unknown as NodeJS.ProcessEnv)).toBe(false);
  });
});

describe("addresses and identities", () => {
  it("compares addresses as the app stores them", () => {
    expect(sameEmail(" Ada@Example.com ", "ada@example.com")).toBe(true);
    expect(sameEmail("ada@example.com", "ada@example.org")).toBe(false);
    expect(sameEmail("", "")).toBe(false);
    expect(sameEmail(null, null)).toBe(false);
  });

  it("reads the Google identity and its verified flag", () => {
    expect(
      googleIdentityOf([{ provider: "email", identity_data: { email: "a@b.co" } }]),
    ).toBeNull();
    expect(
      googleIdentityOf([
        { provider: "google", identity_data: { email: "a@b.co", email_verified: true } },
      ]),
    ).toEqual({ email: "a@b.co", verified: true });
    expect(
      googleIdentityOf([{ provider: "google", identity_data: { email: "a@b.co" } }])?.verified,
    ).toBe(false);
  });

  it("is usable only verified, on the login's own confirmed address", () => {
    const ok = { email: "a@b.co", verified: true };
    expect(googleIdentityUsable(ok, { email: "A@b.co", emailConfirmed: true })).toBe(true);
    expect(googleIdentityUsable(ok, { email: "a@b.co", emailConfirmed: false })).toBe(false);
    expect(
      googleIdentityUsable({ ...ok, verified: false }, { email: "a@b.co", emailConfirmed: true }),
    ).toBe(false);
    expect(googleIdentityUsable(ok, { email: "c@b.co", emailConfirmed: true })).toBe(false);
    expect(googleIdentityUsable(null, { email: "a@b.co", emailConfirmed: true })).toBe(false);
  });

  it("needs every Google identity usable (security review M1)", () => {
    const user = { email: "a@b.co", emailConfirmed: true };
    const ok = { email: "a@b.co", verified: true };
    expect(googleIdentitiesUsable([ok], user)).toBe(true);
    expect(googleIdentitiesUsable([ok, { email: "x@evil.example", verified: true }], user)).toBe(
      false,
    );
    expect(googleIdentitiesUsable([], user)).toBe(false);
  });

  it("refuses to unlink Google while no password stays", () => {
    expect(canUnlinkGoogle({ hasPassword: false, googleLinked: true })).toBe(false);
    expect(canUnlinkGoogle({ hasPassword: true, googleLinked: true })).toBe(true);
    expect(canUnlinkGoogle({ hasPassword: true, googleLinked: false })).toBe(false);
  });

  it("builds the start link with a safe next only", () => {
    expect(googleStartHref("sign-in")).toBe("/auth/google?intent=sign-in");
    expect(googleStartHref("join", `/join/${TOKEN}`)).toBe(
      `/auth/google?intent=join&next=${encodeURIComponent(`/join/${TOKEN}`)}`,
    );
    expect(googleStartHref("sign-in", "https://evil.example/app")).toBe(
      "/auth/google?intent=sign-in&next=%2Fapp",
    );
  });

  it("has a message for each refusal and nothing for unknown codes", () => {
    expect(googleErrorMessage("google_email")).toMatch(/isn't verified/);
    expect(googleErrorMessage("google_worker")).toMatch(/staff ID and PIN/);
    expect(googleErrorMessage("nope")).toBeUndefined();
    expect(googleErrorMessage(null)).toBeUndefined();
  });
});

describe("where a Google sign-in lands", () => {
  const good: GoogleLandingInput = {
    next: "/app",
    isWorkerLogin: false,
    userEmail: "ada@example.com",
    emailConfirmed: true,
    googles: [{ email: "ada@example.com", verified: true }],
    invite: null,
    roles: ["owner"],
  };

  it("goes on to next for a manager", () => {
    expect(googleLanding(good)).toEqual({ type: "redirect", path: "/app" });
    expect(googleLanding({ ...good, next: "/app/people" })).toEqual({
      type: "redirect",
      path: "/app/people",
    });
  });

  it("refuses a worker login", () => {
    expect(googleLanding({ ...good, isWorkerLogin: true })).toMatchObject({
      type: "refuse",
      path: "/sign-in?error=google_worker",
    });
  });

  it("refuses an unverified Google address and drops a Google identity with another address", () => {
    expect(
      googleLanding({ ...good, googles: [{ email: "ada@example.com", verified: false }] }),
    ).toEqual({
      type: "refuse",
      path: "/sign-in?error=google_email",
      dropGoogleIdentity: false,
    });
    expect(
      googleLanding({ ...good, googles: [{ email: "other@example.com", verified: true }] }),
    ).toEqual({
      type: "refuse",
      path: "/sign-in?error=google_email",
      dropGoogleIdentity: true,
    });
    expect(googleLanding({ ...good, emailConfirmed: false })).toMatchObject({ type: "refuse" });
    expect(googleLanding({ ...good, googles: [] })).toMatchObject({ type: "refuse" });
  });

  it("accepts an invite only for the invited address", () => {
    const join = `/join/${TOKEN}`;
    expect(
      googleLanding({ ...good, next: join, roles: [], invite: { email: "ada@example.com" } }),
    ).toEqual({
      type: "redirect",
      path: join,
    });
    expect(
      googleLanding({ ...good, next: join, roles: [], invite: { email: "bob@example.com" } }),
    ).toEqual({
      type: "refuse",
      path: `${join}?error=google_email`,
      dropGoogleIdentity: false,
    });
  });

  it("sends a login with only worker memberships to no access", () => {
    expect(googleLanding({ ...good, roles: ["worker"] })).toEqual({
      type: "redirect",
      path: "/no-access",
    });
  });

  it("sends a new login with no company to name one, unless going to an invite", () => {
    expect(googleLanding({ ...good, roles: [] })).toEqual({
      type: "redirect",
      path: "/create-company",
    });
    expect(googleLanding({ ...good, roles: [], next: `/onboard/${TOKEN}` })).toEqual({
      type: "redirect",
      path: `/onboard/${TOKEN}`,
    });
  });
});

describe("the proxy and a Google session", () => {
  it("never sends a Google manager to choose a password (needsPassword is false for them)", () => {
    expect(proxyDecision("/app", "", true, false, false)).toEqual({ type: "next" });
    expect(proxyDecision("/m", "", true, false, false)).toEqual({ type: "next" });
  });
});

// ------------------------------------------------------------------------------------------
// Server side, with a mocked Supabase client
// ------------------------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  client: null as unknown,
  invite: { state: "invalid" } as Record<string, unknown>,
  allowed: true,
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: vi.fn(async () => mocks.client),
}));
vi.mock("@/server/identity/team-invite-lookup", () => ({
  lookupTeamInvite: vi.fn(async () => mocks.invite),
}));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async () => ({ data: mocks.allowed, error: null }),
  }),
}));

interface FakeUser {
  id: string;
  email: string;
  email_confirmed_at: string | null;
  app_metadata: Record<string, unknown>;
  user_metadata: Record<string, unknown>;
  identities: { provider: string; identity_data: Record<string, unknown> }[];
}

function fakeClient(user: FakeUser, roles: string[] = ["owner"]) {
  const calls = { signOut: 0, unlink: 0, updateUser: [] as unknown[], oauth: [] as unknown[] };
  const builder = {
    select: () => builder,
    eq: () => Promise.resolve({ data: roles.map((role) => ({ role })), error: null }),
  };
  const client = {
    calls,
    from: () => builder,
    auth: {
      getUser: async () => ({ data: { user }, error: null }),
      getClaims: async () => ({ data: { claims: { sub: user.id, amr: OAUTH } }, error: null }),
      signOut: async () => {
        calls.signOut += 1;
        return { error: null };
      },
      unlinkIdentity: async () => {
        calls.unlink += 1;
        return { data: {}, error: null };
      },
      updateUser: async (attrs: unknown) => {
        calls.updateUser.push(attrs);
        return { data: {}, error: null };
      },
      signInWithOAuth: async (input: unknown) => {
        calls.oauth.push(input);
        return {
          data: { url: "http://127.0.0.1:55321/auth/v1/authorize?provider=google" },
          error: null,
        };
      },
    },
  };
  return client;
}

const OWNER: FakeUser = {
  id: "a0000000-0000-4000-8000-000000000001",
  email: "ada@example.com",
  email_confirmed_at: "2026-12-16T10:00:00Z",
  app_metadata: { provider: "google" },
  user_metadata: { full_name: "Ada Obi", avatar_url: "https://photo.example/a.jpg" },
  identities: [
    { provider: "google", identity_data: { email: "ada@example.com", email_verified: true } },
  ],
};

beforeEach(() => {
  mocks.invite = { state: "invalid" };
  mocks.allowed = true;
});

describe("finishGoogleSignIn", () => {
  it("lands a manager on next and clears the Google photo link from the session", async () => {
    const client = fakeClient(OWNER);
    const { finishGoogleSignIn } = await import("@/server/identity/google");
    const landing = await finishGoogleSignIn(client as never, OWNER as never, "/app");
    expect(landing).toEqual({ type: "redirect", path: "/app" });
    expect(client.calls.signOut).toBe(0);
    expect(client.calls.updateUser).toEqual([{ data: { avatar_url: null, picture: null } }]);
  });

  it("signs out and unlinks a Google identity with another address", async () => {
    const user: FakeUser = {
      ...OWNER,
      identities: [
        { provider: "email", identity_data: { email: "ada@example.com" } },
        { provider: "google", identity_data: { email: "ada@gmail.com", email_verified: true } },
      ],
    };
    const client = fakeClient(user);
    const { finishGoogleSignIn } = await import("@/server/identity/google");
    const landing = await finishGoogleSignIn(
      client as never,
      user as never,
      "/app/settings/account",
    );
    expect(landing).toMatchObject({ type: "refuse", path: "/sign-in?error=google_email" });
    expect(client.calls.unlink).toBe(1);
    expect(client.calls.signOut).toBe(1);
  });

  it("signs out a Google sign-in for an invite sent to another address", async () => {
    mocks.invite = { state: "pending", email: "bob@example.com" };
    const client = fakeClient(OWNER, []);
    const { finishGoogleSignIn } = await import("@/server/identity/google");
    const landing = await finishGoogleSignIn(client as never, OWNER as never, `/join/${TOKEN}`);
    expect(landing).toMatchObject({ type: "refuse", path: `/join/${TOKEN}?error=google_email` });
    expect(client.calls.signOut).toBe(1);
  });

  it("sends a new Google login with no company to /create-company and makes nothing", async () => {
    const client = fakeClient(OWNER, []);
    const { finishGoogleSignIn } = await import("@/server/identity/google");
    expect(await finishGoogleSignIn(client as never, OWNER as never, "/app")).toEqual({
      type: "redirect",
      path: "/create-company",
    });
  });

  it("refuses a worker login", async () => {
    const worker = { ...OWNER, app_metadata: { login: "worker" } };
    const client = fakeClient(worker, ["worker"]);
    const { finishGoogleSignIn } = await import("@/server/identity/google");
    expect(await finishGoogleSignIn(client as never, worker as never, "/app")).toMatchObject({
      type: "refuse",
      path: "/sign-in?error=google_worker",
    });
    expect(client.calls.signOut).toBe(1);
  });
});

describe("the password steps for a Google-only login", () => {
  it("says to set a password first when the login has none, and nothing once it has one", async () => {
    const { passwordMissingMessage, SET_PASSWORD_FIRST } = await import("@/server/identity/google");
    expect(await passwordMissingMessage(fakeClient(OWNER) as never)).toBe(SET_PASSWORD_FIRST);
    const withPassword = {
      ...OWNER,
      app_metadata: { password_set_at: "2026-12-16T11:00:00Z" },
    };
    expect(await passwordMissingMessage(fakeClient(withPassword) as never)).toBeNull();
    expect(SET_PASSWORD_FIRST).toMatch(/Settings > Your account/);
  });
});

describe("the start route", () => {
  async function get(url: string, env: Record<string, string | undefined>) {
    const saved = { ...process.env };
    Object.assign(process.env, env);
    try {
      const { GET } = await import("@/app/auth/google/route");
      const { NextRequest } = await import("next/server");
      return await GET(new NextRequest(url, { headers: { "x-real-ip": "203.0.113.9" } }));
    } finally {
      process.env = saved;
    }
  }

  it("refuses while the switch is off", async () => {
    mocks.client = fakeClient(OWNER);
    const response = await get("http://localhost:3000/auth/google?intent=sign-in", {
      GOOGLE_SIGN_IN_ENABLED: undefined,
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("http://localhost:3000/sign-in?error=google_off");
  });

  it("refuses an unknown intent and a busy address", async () => {
    mocks.client = fakeClient(OWNER);
    let response = await get("http://localhost:3000/auth/google?intent=admin", {
      GOOGLE_SIGN_IN_ENABLED: "true",
    });
    expect(response.headers.get("location")).toContain("error=google_off");
    mocks.allowed = false;
    response = await get("http://localhost:3000/auth/google?intent=sign-up", {
      GOOGLE_SIGN_IN_ENABLED: "true",
    });
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/sign-up?error=google_busy",
    );
  });

  it("sends the browser to Supabase's Google URL, back to /auth/callback with a safe next", async () => {
    const client = fakeClient(OWNER);
    mocks.client = client;
    const response = await get(
      `http://localhost:3000/auth/google?intent=join&next=${encodeURIComponent("//evil.example")}`,
      { GOOGLE_SIGN_IN_ENABLED: "true", NEXT_PUBLIC_APP_URL: "" },
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("/auth/v1/authorize?provider=google");
    expect(client.calls.oauth).toEqual([
      {
        provider: "google",
        options: {
          redirectTo: "http://localhost:3000/auth/callback?next=%2Fapp",
          queryParams: { prompt: "select_account" },
          skipBrowserRedirect: true,
        },
      },
    ]);
  });
});

describe("owners hear about a first Google link (review M1)", () => {
  it("counts only Google identities made in the last 15 minutes, and makes a stable ref", async () => {
    const { freshGoogleIdentities, noticeRef } = await import("@/server/identity/google-notices");
    const now = Date.parse("2026-12-16T12:00:00Z");
    const identities = [
      { provider: "google", identity_id: "i1", created_at: "2026-12-16T11:50:00Z" },
      { provider: "google", identity_id: "i2", created_at: "2026-12-16T11:00:00Z" },
      { provider: "email", identity_id: "i3", created_at: "2026-12-16T11:59:00Z" },
    ];
    expect(freshGoogleIdentities({ identities } as never, now).map((i) => i.identity_id)).toEqual([
      "i1",
    ]);
    const ref = noticeRef("org-1", "i1");
    expect(ref).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(noticeRef("org-1", "i1")).toBe(ref);
    expect(noticeRef("org-2", "i1")).not.toBe(ref);
  });

  it("emails each owner once per company within the caps, and nothing for an old link", async () => {
    const { notifyGoogleLinked } = await import("@/server/identity/google-notices");
    const sent: string[] = [];
    const claims: unknown[] = [];
    const table = (rows: unknown[]) => {
      const b = {
        select: () => b,
        eq: () => b,
        maybeSingle: async () => ({ data: { full_name: "Ada Obi" }, error: null }),
        then: (resolve: (r: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(resolve),
      };
      return b;
    };
    const admin = {
      from: (name: string) =>
        name === "profiles"
          ? table([])
          : {
              select: (cols: string) =>
                cols.includes("organisations")
                  ? table([
                      {
                        organisation_id: "o1",
                        role: "admin",
                        organisations: { name: "Apapa Guards" },
                      },
                    ])
                  : table([{ user_id: "owner-1" }]),
            },
      auth: {
        admin: {
          getUserById: async () => ({
            data: {
              user: { email: "owner@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" },
            },
          }),
        },
      },
      rpc: async (_name: string, args: unknown) => {
        claims.push(args);
        return { data: true, error: null };
      },
    };
    const user = {
      id: "u1",
      email: "ada@example.com",
      identities: [{ provider: "google", identity_id: "g1", created_at: new Date().toISOString() }],
    };
    const send = async (input: { to: string }) => {
      sent.push(input.to);
      return { status: "sent" as const, id: "x" };
    };
    expect(
      await notifyGoogleLinked(user as never, { admin: admin as never, send: send as never }),
    ).toBe(1);
    expect(sent).toEqual(["owner@example.com"]);
    expect(claims).toMatchObject([
      { p_organisation_id: "o1", p_kind: "google_linked", p_recipients: 1 },
    ]);
    const old = {
      ...user,
      identities: [{ ...user.identities[0], created_at: "2026-01-01T00:00:00Z" }],
    };
    expect(
      await notifyGoogleLinked(old as never, { admin: admin as never, send: send as never }),
    ).toBe(0);
  });
});

describe("the daily job sends the owners' email for links the callback never saw (re-review L-R1)", () => {
  it("handles each outbox row once and marks it done", async () => {
    const { sendGoogleLinkNotices } = await import("@/server/identity/google-notices");
    const done: string[] = [];
    const sent: string[] = [];
    const table = (rows: unknown[]) => {
      const b = {
        select: () => b,
        eq: () => b,
        maybeSingle: async () => ({ data: { full_name: "Ada Obi" }, error: null }),
        then: (resolve: (r: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(resolve),
      };
      return b;
    };
    const admin = {
      from: (name: string) =>
        name === "profiles"
          ? table([])
          : {
              select: (cols: string) =>
                cols.includes("organisations")
                  ? table([
                      { organisation_id: "o1", role: "hr", organisations: { name: "Lekki Co" } },
                    ])
                  : table([{ user_id: "owner-1" }]),
            },
      auth: {
        admin: {
          getUserById: async (id: string) => ({
            data: {
              user:
                id === "u1"
                  ? { id: "u1", email: "ada@example.com", identities: [] }
                  : { email: "owner@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" },
            },
            error: null,
          }),
        },
      },
      rpc: async (name: string, args: { p_identity_id?: string }) => {
        if (name === "google_link_notices_due") {
          return { data: [{ identity_id: "g-old", user_id: "u1" }], error: null };
        }
        if (name === "google_link_notice_done") done.push(args.p_identity_id ?? "");
        return { data: true, error: null };
      },
    };
    const send = async (input: { to: string }) => {
      sent.push(input.to);
      return { status: "sent" as const, id: "x" };
    };
    expect(await sendGoogleLinkNotices({ admin: admin as never, send: send as never })).toBe(1);
    expect(sent).toEqual(["owner@example.com"]);
    expect(done).toEqual(["g-old"]);
  });
});
