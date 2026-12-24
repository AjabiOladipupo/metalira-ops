/**
 * Slice 2.6a: what the app does about two-step sign-in around the database's own check
 * (tests/rls/two-step.test.ts). Here: which page comes next, the try-out's narrow door, the app being newer
 * or older than the database, how a code is checked and counted, and the password-again steps.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signedInWithEmailLink } from "@/lib/auth/amr";
import {
  cleanCode,
  functionMissing,
  TWO_STEP_OFF,
  TWO_STEP_TEXT,
  tryOutMode,
  twoStepNext,
} from "@/lib/auth/two-step";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/server/identity/two-step-notices", () => ({ sendTwoStepLockNotices: vi.fn() }));
vi.mock("@/lib/supabase/env", () => ({
  getSupabasePublicEnv: () => ({ url: "http://localhost", publishableKey: "pk" }),
}));
const browser = vi.hoisted(() => ({ client: null as unknown, apart: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: vi.fn(async () => browser.client),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => browser.apart) }));

import {
  checkCode,
  codeMessage,
  readTwoStep,
  samePersonAgain,
  signInAgain,
} from "@/server/identity/two-step";

type Answer = { data?: unknown; error?: { code?: string; status?: number } | null };
const MISSING: Answer = { data: null, error: { code: "PGRST202" } };
const ROW = {
  is_on: true,
  passed: false,
  required: false,
  due_at: null,
  overdue: false,
  sees_pay: true,
  metalira_admin: false,
  locked_until: null,
  reset_due_at: null,
  email_confirmed: false,
};

/** A signed-in client whose answers are given; `log` is every call it gets, in order. */
function client(options: {
  rpc?: Record<string, Answer>;
  devices?: string[] | "error";
  aal?: string;
  /** The device whose code is right. */
  right?: string;
  verifyError?: { code?: string; status?: number };
  userId?: string;
}) {
  const log: string[] = [];
  return {
    log,
    rpc: async (name: string) => {
      log.push(name);
      return { data: null, error: null, ...(options.rpc?.[name] ?? {}) };
    },
    auth: {
      getClaims: async () => ({ data: { claims: { aal: options.aal ?? "aal1" } }, error: null }),
      getSession: async () => ({
        data: { session: { access_token: "a", refresh_token: "r" } },
        error: null,
      }),
      setSession: async () => {
        log.push("setSession");
        return { error: null };
      },
      signOut: async ({ scope }: { scope: string }) => {
        log.push(`signOut:${scope}`);
        return { error: null };
      },
      signInWithPassword: async ({ password }: { password: string }) => {
        log.push("signInWithPassword");
        return password === "right"
          ? { data: { user: { id: options.userId ?? "me" } }, error: null }
          : { data: { user: null }, error: { code: "invalid_credentials" } };
      },
      mfa: {
        listFactors: async () =>
          options.devices === "error"
            ? { data: null, error: { code: "boom" } }
            : {
                data: {
                  totp: (options.devices ?? []).map((id) => ({
                    id,
                    status: "verified",
                    friendly_name: id,
                    created_at: id,
                  })),
                },
                error: null,
              },
        challengeAndVerify: async ({ factorId }: { factorId: string }) => {
          log.push(`verify:${factorId}`);
          return factorId === options.right
            ? { error: null }
            : { error: options.verifyError ?? { code: "mfa_verification_failed" } };
        },
      },
    },
  };
}
// The functions take a Supabase client; these stand-ins have only what is used.
type Supabase = Parameters<typeof readTwoStep>[0];
const as = (c: unknown) => c as Supabase;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the page that comes next", () => {
  it("asks only a session that owes something", () => {
    const live = { ...TWO_STEP_OFF, mode: "live" as const };
    expect(twoStepNext(TWO_STEP_OFF)).toBe("none");
    expect(twoStepNext({ ...live, on: true, passed: true })).toBe("none");
    expect(twoStepNext({ ...live, on: true, passed: false })).toBe("code");
    expect(twoStepNext({ ...live, overdue: true, passed: false })).toBe("set_up");
  });

  it("reads a code however it was typed, and nothing else", () => {
    expect(cleanCode("123 456")).toBe("123456");
    expect(cleanCode(" 123-456 ")).toBe("123456");
    for (const bad of ["12345", "1234567", "12345a", "", null, "1".repeat(500), "١٢٣٤٥٦"]) {
      expect(cleanCode(bad)).toBeNull();
    }
  });

  it("a code beside an emailed link is still that link; a code alone isn't one", () => {
    const amr = (...m: string[]) => m.map((method) => ({ method }));
    expect(signedInWithEmailLink(amr("recovery", "totp"))).toBe(true);
    expect(signedInWithEmailLink(amr("totp"))).toBe(false);
    expect(signedInWithEmailLink(amr("password", "totp"))).toBe(false);
  });
});

describe("the try-out's door", () => {
  it("opens on a preview, exactly, when the database says the function doesn't exist, and never else", () => {
    expect(tryOutMode("preview", { code: "PGRST202" })).toBe(true);
    for (const env of ["production", "development", "Preview", "preview ", "", undefined]) {
      expect(tryOutMode(env, { code: "PGRST202" })).toBe(false);
    }
    for (const code of ["42501", "42883", "PGRST301", "PGRST000", "57014", "", undefined, null]) {
      expect(tryOutMode("preview", { code }), String(code)).toBe(false);
      expect(functionMissing({ code })).toBe(false);
    }
    expect(tryOutMode("preview", null)).toBe(false);
  });

  it("asks a login with a phone app for its code, and asks too when the phone apps can't be read", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    const rpc = { my_two_step: MISSING };
    const next = async (c: unknown) => {
      const s = await readTwoStep(as(c));
      return [s.mode, twoStepNext(s)];
    };
    expect(await next(client({ rpc, devices: ["a"] }))).toEqual(["tryout", "code"]);
    expect(await next(client({ rpc, devices: ["a"], aal: "aal2" }))).toEqual(["tryout", "none"]);
    expect(await next(client({ rpc, devices: [] }))).toEqual(["tryout", "none"]);
    expect(await next(client({ rpc, devices: "error" }))).toEqual(["tryout", "code"]);
  });
});

describe("the app and the database arriving at different times", () => {
  it("app first: production asks nothing, whatever phone apps the login has", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const c = client({ rpc: { my_two_step: MISSING }, devices: ["admin-portal"] });
    expect(await readTwoStep(as(c))).toEqual(TWO_STEP_OFF);
    // And the password-again steps are what they were: one sign-in, on the browser's own client.
    browser.client = c;
    const again = await signInAgain({ id: "me", email: "a@b.test" }, "right", undefined);
    expect(again).toMatchObject({ ok: true, supabase: c });
    expect(c.log).toEqual(["my_two_step", "my_two_step", "signInWithPassword"]);
    // A code nobody would count is never looked at.
    expect(
      await checkCode(
        as(client({ rpc: { two_step_try_code: MISSING }, devices: ["a"], right: "a" })),
        "123456",
      ),
    ).toBe("failed");
  });

  it("database first: nobody has it on yet, so it answers off", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const row = { ...ROW, is_on: false, passed: true };
    const s = await readTwoStep(as(client({ rpc: { my_two_step: { data: [row] } } })));
    expect(twoStepNext(s)).toBe("none");
    // The check taken out again, or a sign-in that doesn't count: no row.
    expect(await readTwoStep(as(client({ rpc: { my_two_step: { data: [] } } })))).toEqual(
      TWO_STEP_OFF,
    );
  });
});

describe("checking a code", () => {
  const ok: Record<string, Answer> = { two_step_try_code: { data: true } };

  it("counts the try first, then asks each phone app, and stops at the right one", async () => {
    const c = client({ rpc: ok, devices: ["phone", "spare", "third"], right: "spare" });
    expect(await checkCode(as(c), "123456")).toBe("right");
    expect(c.log).toEqual([
      "two_step_try_code",
      "verify:phone",
      "verify:spare",
      "two_step_code_right",
    ]);
  });

  it("looks at no code while locked, or when the count can't be read", async () => {
    const locked = client({
      rpc: { two_step_try_code: { data: false } },
      devices: ["a"],
      right: "a",
    });
    expect(await checkCode(as(locked), "123456")).toBe("locked");
    const broken = client({
      rpc: { two_step_try_code: { error: { code: "57014" } } },
      devices: ["a"],
      right: "a",
    });
    expect(await checkCode(as(broken), "123456")).toBe("failed");
    expect([...locked.log, ...broken.log].some((l) => l.startsWith("verify"))).toBe(false);
  });

  it("the fifth wrong code says so; two in a row point at the phone's clock", async () => {
    const wrong = client({ rpc: ok, devices: ["a", "b"] });
    expect(await checkCode(as(wrong), "123456")).toBe("wrong");
    const fifth = client({ rpc: { ...ok, two_step_code_wrong: { data: true } }, devices: ["a"] });
    expect(await checkCode(as(fifth), "123456")).toBe("locked");
    expect(codeMessage("wrong", 1)).toBe(TWO_STEP_TEXT.wrong);
    expect(codeMessage("wrong", 2)).toContain("Check that your phone sets its time automatically");
    const busy = client({ rpc: ok, devices: ["a"], verifyError: { status: 429 } });
    expect(await checkCode(as(busy), "123456")).toBe("busy");
  });
});

describe("the steps that ask for the password again", () => {
  const me = { id: "me", email: "a@b.test" };
  const on = { my_two_step: { data: [{ ...ROW, passed: true }] } };
  const counts: Record<string, Answer> = { two_step_try_code: { data: true } };

  beforeEach(() => {
    browser.client = client({ rpc: on });
  });
  const browserLog = () => (browser.client as { log: string[] }).log;

  it("move the browser to the new sign-in only when the password and the code are both right", async () => {
    browser.apart = client({ rpc: counts, devices: ["a"], right: "a" });
    expect(await signInAgain(me, "right", "123456")).toMatchObject({ ok: true });
    expect(browserLog()).toEqual(["my_two_step", "setSession"]);
  });

  it("leave the browser as it was after a missing or wrong code or a wrong password", async () => {
    browser.apart = client({ rpc: counts, devices: ["a"] });
    expect(await signInAgain(me, "right", "")).toMatchObject({ ok: false, field: "code" });
    expect(await signInAgain(me, "right", "123456")).toMatchObject({ ok: false, field: "code" });
    expect(await signInAgain(me, "wrong", "123456")).toMatchObject({
      ok: false,
      field: "password",
    });
    expect(browserLog().filter((l) => l !== "my_two_step")).toEqual([]);
    // The sign-in tried apart doesn't stay open.
    expect((browser.apart as { log: string[] }).log).toContain("signOut:local");
  });

  it("signing a letter asks for both, moves nothing, and closes the sign-in it tried, right or wrong", async () => {
    const tried = async (typed: {
      password?: string;
      code?: string;
      right?: string;
      on?: boolean;
    }) => {
      browser.client = client({ rpc: typed.on === false ? {} : on });
      const apart = client({ rpc: counts, devices: ["a"], right: typed.right ?? "a" });
      browser.apart = apart;
      const answer = await samePersonAgain(me, typed.password ?? "right", typed.code);
      expect(browserLog()).toEqual(["my_two_step"]);
      const opened = apart.log.filter((l) => l === "signInWithPassword").length;
      const closed = apart.log.filter((l) => l === "signOut:local").length;
      return { answer: answer.ok || answer.field, opened, closed };
    };
    expect(await tried({ code: "123456" })).toEqual({ answer: true, opened: 1, closed: 1 });
    expect(await tried({ code: "123456", right: "none" })).toEqual({
      answer: "code",
      opened: 1,
      closed: 1,
    });
    expect(await tried({ code: "" })).toEqual({ answer: "code", opened: 0, closed: 0 });
    expect(await tried({ password: "wrong", code: "123456" })).toEqual({
      answer: "password",
      opened: 1,
      closed: 0,
    });
    // Without two-step: the password alone, as before.
    expect(await tried({ on: false })).toEqual({ answer: true, opened: 1, closed: 1 });
  });

  it("closes the sign-in it tried even when the code check itself breaks", async () => {
    const apart = client({ rpc: counts, devices: ["a"], right: "a" });
    apart.auth.mfa.challengeAndVerify = async () => {
      throw new Error("the network went");
    };
    browser.apart = apart;
    await expect(samePersonAgain(me, "right", "123456")).rejects.toThrow("network");
    expect(apart.log).toContain("signOut:local");
  });

  it("never take somebody else's sign-in", async () => {
    browser.apart = client({ rpc: counts, devices: ["a"], right: "a", userId: "other" });
    expect(await signInAgain(me, "right", "123456")).toMatchObject({
      ok: false,
      field: "password",
    });
  });
});
