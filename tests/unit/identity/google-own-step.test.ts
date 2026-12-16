/**
 * Slice GS.2, our own Google step (docs/GOOGLE_SIGN_IN.md "GS.2 own Google step"): the start route
 * (sealed flow cookie, Google's URL with S256 PKCE and the hashed nonce) and the callback (state,
 * cookie, Google's errors, the token exchange, signInWithIdToken with the raw nonce, then GS.1's
 * landing). Google and Supabase are never called: fetch and the Supabase client are mocked.
 */
import { createHash, randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PII_KEY = randomBytes(32).toString("base64");

const mocks = vi.hoisted(() => ({
  client: null as unknown,
  allowed: true,
}));

vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: vi.fn(async () => mocks.client),
}));
vi.mock("@/server/identity/team-invite-lookup", () => ({
  lookupTeamInvite: vi.fn(async () => ({ state: "invalid" })),
}));
vi.mock("@/server/identity/google-notices", () => ({
  notifyGoogleLinked: vi.fn(async () => 0),
}));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async () => ({ data: mocks.allowed, error: null }),
  }),
}));

const ORIGIN = "http://localhost:3000";
const CLIENT_ID = "123-abc.apps.googleusercontent.com";
const CLIENT_SECRET = "test-client-secret-value";
const CODE = "4/0AQ-test-authorisation-code";
const ID_TOKEN = "eyJhbGciOiJSUzI1NiJ9.test-id-token-body.test-signature";
const ACCESS_TOKEN = "ya29.test-access-token";

interface FakeUser {
  id: string;
  email: string;
  email_confirmed_at: string | null;
  app_metadata: Record<string, unknown>;
  user_metadata: Record<string, unknown>;
  identities: { provider: string; identity_data: Record<string, unknown> }[];
}

const OWNER: FakeUser = {
  id: "a0000000-0000-4000-8000-000000000001",
  email: "ada@example.com",
  email_confirmed_at: "2026-12-16T10:00:00Z",
  app_metadata: { provider: "google" },
  user_metadata: { full_name: "Ada Obi" },
  identities: [
    { provider: "google", identity_data: { email: "ada@example.com", email_verified: true } },
  ],
};

function fakeClient(
  options: {
    idTokenError?: { code: string } | null;
    amr?: { method: string }[];
  } = {},
) {
  const calls = { idToken: [] as unknown[], signOut: 0 };
  const builder = {
    select: () => builder,
    eq: () => Promise.resolve({ data: [{ role: "owner" }], error: null }),
  };
  return {
    calls,
    from: () => builder,
    rpc: async () => ({ data: false, error: null }),
    auth: {
      signInWithIdToken: async (input: unknown) => {
        calls.idToken.push(input);
        return { data: {}, error: options.idTokenError ?? null };
      },
      getUser: async () => ({ data: { user: OWNER }, error: null }),
      getClaims: async () => ({
        data: { claims: { sub: OWNER.id, amr: options.amr ?? [{ method: "oauth" }] } },
        error: null,
      }),
      signOut: async () => {
        calls.signOut += 1;
        return { error: null };
      },
      updateUser: async () => ({ data: {}, error: null }),
      unlinkIdentity: async () => ({ data: {}, error: null }),
    },
  };
}

function setEnv(extra: Record<string, string> = {}) {
  vi.stubEnv("PII_ENCRYPTION_KEY", PII_KEY);
  vi.stubEnv("GOOGLE_SIGN_IN_ENABLED", "true");
  vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", CLIENT_ID);
  vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", CLIENT_SECRET);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
  vi.stubEnv("VERCEL", "");
  for (const [key, value] of Object.entries(extra)) vi.stubEnv(key, value);
}

async function request(url: string, cookie?: string) {
  const { NextRequest } = await import("next/server");
  const headers: Record<string, string> = { "x-real-ip": "203.0.113.9" };
  if (cookie) headers.cookie = cookie;
  return new NextRequest(url, { headers });
}

async function start(url: string) {
  const { GET } = await import("@/app/auth/google/route");
  return GET(await request(url));
}

async function callback(url: string, cookie?: string) {
  const { GET } = await import("@/app/auth/google/callback/route");
  return GET(await request(url, cookie));
}

/** A sealed flow cookie as the start route makes it. */
async function flowCookie(
  next = "/app",
  intent: "sign-in" | "sign-up" | "join" = "sign-in",
  now?: Date,
) {
  const oauth = await import("@/server/identity/google-oauth");
  const flow = oauth.newGoogleFlow(next, intent, now);
  return { flow, cookie: `${oauth.GOOGLE_FLOW_COOKIE}=${oauth.sealGoogleFlow(flow)}` };
}

function tokenResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

let fetchMock: ReturnType<typeof vi.fn>;
let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mocks.allowed = true;
  mocks.client = fakeClient();
  setEnv();
  fetchMock = vi.fn(async () =>
    tokenResponse({ id_token: ID_TOKEN, access_token: ACCESS_TOKEN, token_type: "Bearer" }),
  );
  vi.stubGlobal("fetch", fetchMock);
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  // Nothing secret is ever logged: no code, token, secret or address.
  const logged = JSON.stringify(errors.mock.calls);
  for (const secret of [CODE, ID_TOKEN, ACCESS_TOKEN, CLIENT_SECRET, OWNER.email]) {
    expect(logged).not.toContain(secret);
  }
  errors.mockRestore();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the start route", () => {
  it("refuses while the switch is off or the OAuth client isn't set", async () => {
    vi.stubEnv("GOOGLE_SIGN_IN_ENABLED", "");
    let response = await start(`${ORIGIN}/auth/google?intent=sign-in`);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-in?error=google_off`);

    setEnv({ GOOGLE_OAUTH_CLIENT_SECRET: "" });
    response = await start(`${ORIGIN}/auth/google?intent=sign-up`);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-up?error=google_off`);
    expect(response.cookies.get("ml_google_flow")).toBeUndefined();
  });

  it("refuses an unknown intent and a busy address", async () => {
    let response = await start(`${ORIGIN}/auth/google?intent=admin`);
    expect(response.headers.get("location")).toContain("error=google_off");
    mocks.allowed = false;
    response = await start(`${ORIGIN}/auth/google?intent=sign-up`);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-up?error=google_busy`);
  });

  it("never takes the redirect URI from the request on Vercel", async () => {
    setEnv({ VERCEL: "1" });
    const response = await start(`${ORIGIN}/auth/google?intent=sign-in`);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-in?error=google_off`);
  });

  it("uses the configured app origin for the redirect URI", async () => {
    setEnv({ VERCEL: "1", NEXT_PUBLIC_APP_URL: "https://ops.example.test" });
    const response = await start(`${ORIGIN}/auth/google?intent=sign-in`);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.searchParams.get("redirect_uri")).toBe(
      "https://ops.example.test/auth/google/callback",
    );
    // Secure on https.
    expect(response.headers.get("set-cookie")).toMatch(/;\s*Secure/i);
  });

  it("sends the browser to Google with state, S256 PKCE and the hashed nonce, and seals them in a cookie", async () => {
    const response = await start(
      `${ORIGIN}/auth/google?intent=join&next=${encodeURIComponent("//evil.example")}`,
    );
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    const q = location.searchParams;
    expect(q.get("client_id")).toBe(CLIENT_ID);
    expect(q.get("redirect_uri")).toBe(`${ORIGIN}/auth/google/callback`);
    expect(q.get("response_type")).toBe("code");
    expect(q.get("scope")).toBe("openid email profile");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("prompt")).toBe("select_account");
    // No secret goes to the browser.
    expect(location.toString()).not.toContain(CLIENT_SECRET);

    const cookie = response.cookies.get("ml_google_flow");
    expect(cookie).toBeDefined();
    const header = response.headers.get("set-cookie") ?? "";
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=lax/i);
    expect(header).toMatch(/Path=\/auth\/google(;|$)/);
    expect(header).toMatch(/Max-Age=600/);

    const { openGoogleFlow } = await import("@/server/identity/google-oauth");
    const flow = openGoogleFlow(cookie?.value);
    expect(flow).not.toBeNull();
    expect(flow?.state).toBe(q.get("state"));
    expect(flow?.intent).toBe("join");
    expect(flow?.next).toBe("/app");
    expect(q.get("code_challenge")).toBe(
      createHash("sha256")
        .update(flow?.verifier ?? "")
        .digest("base64url"),
    );
    // Google gets SHA-256 hex of the raw nonce; the raw nonce never leaves the server.
    expect(q.get("nonce")).toBe(
      createHash("sha256")
        .update(flow?.nonce ?? "")
        .digest("hex"),
    );
    expect(location.toString()).not.toContain(flow?.nonce ?? "missing");
    expect(location.toString()).not.toContain(flow?.verifier ?? "missing");
    // The cookie is sealed: none of the values are readable in it.
    for (const value of [flow?.state, flow?.nonce, flow?.verifier]) {
      expect(cookie?.value).not.toContain(value ?? "missing");
    }
  });

  it("makes fresh values for every start", async () => {
    const one = new URL(
      (await start(`${ORIGIN}/auth/google?intent=sign-in`)).headers.get("location") ?? "",
    );
    const two = new URL(
      (await start(`${ORIGIN}/auth/google?intent=sign-in`)).headers.get("location") ?? "",
    );
    for (const key of ["state", "nonce", "code_challenge"]) {
      expect(one.searchParams.get(key)).not.toBe(two.searchParams.get(key));
    }
  });
});

describe("the sealed flow", () => {
  it("refuses an altered, foreign, expired or far-future cookie", async () => {
    const oauth = await import("@/server/identity/google-oauth");
    const now = new Date("2026-12-16T12:00:00Z");
    const sealed = oauth.sealGoogleFlow(oauth.newGoogleFlow("/app", "sign-in", now));
    expect(oauth.openGoogleFlow(sealed, now)).not.toBeNull();
    // 10 minutes and a second later.
    expect(oauth.openGoogleFlow(sealed, new Date(now.getTime() + 601_000))).toBeNull();
    // Made "later" than a flow ever lives.
    const future = oauth.sealGoogleFlow(
      oauth.newGoogleFlow("/app", "sign-in", new Date(now.getTime() + 3_600_000)),
    );
    expect(oauth.openGoogleFlow(future, now)).toBeNull();
    const bytes = Buffer.from(sealed, "base64url");
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
    expect(oauth.openGoogleFlow(bytes.toString("base64url"), now)).toBeNull();
    expect(oauth.openGoogleFlow("", now)).toBeNull();
    expect(oauth.openGoogleFlow("not a cookie!", now)).toBeNull();
    // Sealed under another key.
    vi.stubEnv("PII_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    expect(oauth.openGoogleFlow(sealed, now)).toBeNull();
  });
});

describe("the callback", () => {
  function expectCleared(response: Response) {
    const header = response.headers.get("set-cookie") ?? "";
    expect(header).toMatch(/ml_google_flow=;/);
    expect(header).toMatch(/Path=\/auth\/google(;|$)/);
  }

  it("refuses without the flow cookie, and calls nobody", async () => {
    const response = await callback(`${ORIGIN}/auth/google/callback?state=x&code=${CODE}`);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-in?error=google_failed`);
    expectCleared(response);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a state that isn't the cookie's (login CSRF)", async () => {
    const { cookie } = await flowCookie();
    const response = await callback(
      `${ORIGIN}/auth/google/callback?state=${"A".repeat(43)}&code=${CODE}`,
      cookie,
    );
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-in?error=google_failed`);
    expectCleared(response);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an expired cookie", async () => {
    const { flow, cookie } = await flowCookie(
      "/app",
      "sign-in",
      new Date(Date.now() - 11 * 60_000),
    );
    const response = await callback(
      `${ORIGIN}/auth/google/callback?state=${flow.state}&code=${CODE}`,
      cookie,
    );
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-in?error=google_failed`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says plainly when Google returns an error, back where the flow started", async () => {
    const { flow, cookie } = await flowCookie("/app", "sign-up");
    let response = await callback(
      `${ORIGIN}/auth/google/callback?state=${flow.state}&error=access_denied`,
      cookie,
    );
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-up?error=google_cancelled`);
    expectCleared(response);
    response = await callback(
      `${ORIGIN}/auth/google/callback?state=${flow.state}&error=server_error&code=${CODE}`,
      cookie,
    );
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-up?error=google_failed`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses while the switch is off", async () => {
    const { flow, cookie } = await flowCookie();
    vi.stubEnv("GOOGLE_SIGN_IN_ENABLED", "");
    const response = await callback(
      `${ORIGIN}/auth/google/callback?state=${flow.state}&code=${CODE}`,
      cookie,
    );
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-in?error=google_off`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses when the token exchange fails or returns no ID token", async () => {
    const { flow, cookie } = await flowCookie();
    const url = `${ORIGIN}/auth/google/callback?state=${flow.state}&code=${CODE}`;
    fetchMock.mockResolvedValueOnce(tokenResponse({ error: "invalid_grant" }, 400));
    expect((await callback(url, cookie)).headers.get("location")).toBe(
      `${ORIGIN}/sign-in?error=google_failed`,
    );
    fetchMock.mockResolvedValueOnce(tokenResponse({ access_token: ACCESS_TOKEN }));
    expect((await callback(url, cookie)).headers.get("location")).toBe(
      `${ORIGIN}/sign-in?error=google_failed`,
    );
    fetchMock.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    expect((await callback(url, cookie)).headers.get("location")).toBe(
      `${ORIGIN}/sign-in?error=google_failed`,
    );
    fetchMock.mockResolvedValueOnce(new Response(`not json ${ID_TOKEN}`, { status: 200 }));
    expect((await callback(url, cookie)).headers.get("location")).toBe(
      `${ORIGIN}/sign-in?error=google_failed`,
    );
    expect((mocks.client as ReturnType<typeof fakeClient>).calls.idToken).toEqual([]);
  });

  it("swaps the code with the secret and verifier, hands Supabase the ID token with the raw nonce, and lands on next", async () => {
    const client = fakeClient();
    mocks.client = client;
    const { flow, cookie } = await flowCookie("/app/people");
    const response = await callback(
      `${ORIGIN}/auth/google/callback?state=${flow.state}&code=${encodeURIComponent(CODE)}&scope=openid`,
      cookie,
    );
    expect(response.headers.get("location")).toBe(`${ORIGIN}/app/people`);
    expectCleared(response);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [target, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(target).toBe("https://oauth2.googleapis.com/token");
    expect(init.method).toBe("POST");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const body = new URLSearchParams(String(init.body));
    expect(Object.fromEntries(body)).toEqual({
      grant_type: "authorization_code",
      code: CODE,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      redirect_uri: `${ORIGIN}/auth/google/callback`,
      code_verifier: flow.verifier,
    });

    expect(client.calls.idToken).toEqual([
      { provider: "google", token: ID_TOKEN, nonce: flow.nonce, access_token: ACCESS_TOKEN },
    ]);
    expect(client.calls.signOut).toBe(0);
  });

  it("goes back with a plain refusal when Supabase refuses the ID token", async () => {
    mocks.client = fakeClient({ idTokenError: { code: "bad_oauth_callback" } });
    const { flow, cookie } = await flowCookie("/app", "sign-up");
    const response = await callback(
      `${ORIGIN}/auth/google/callback?state=${flow.state}&code=${CODE}`,
      cookie,
    );
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-up?error=google_failed`);
    expectCleared(response);
  });

  it("signs out a session that isn't a Google one", async () => {
    const client = fakeClient({ amr: [{ method: "password" }] });
    mocks.client = client;
    const { flow, cookie } = await flowCookie();
    const response = await callback(
      `${ORIGIN}/auth/google/callback?state=${flow.state}&code=${CODE}`,
      cookie,
    );
    expect(response.headers.get("location")).toBe(`${ORIGIN}/sign-in?error=google_failed`);
    expect(client.calls.signOut).toBe(1);
  });
});
