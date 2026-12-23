/**
 * Slice 9.0 (docs/PHASE_9.md "What 9.0 built"), the parts that need no database:
 * - M1: the security headers and the report-only Content Security Policy.
 * - M2: the password counter's keys and address bucket, failing closed, and the lock email.
 * - L2: errorSummary, and no server log line prints an error's raw message.
 * - L3: scrubText hides numbers written with separators, and keeps dates, amounts and UUIDs.
 */
import { describe, expect, it, vi } from "vitest";

import { FILTERED, errorSummary, scrubText } from "@/lib/observability/scrub";
import { contentSecurityPolicy, securityHeaders } from "@/lib/security-headers";
import { renderEmail } from "@/server/email/render";
import { SignInLockedEmail, signInLockedSubject } from "@/server/email/templates/sign-in-locked";
import {
  passwordEmailKey,
  passwordIpKey,
  beginPasswordSignIn,
  passwordLimitAddress,
  recordPasswordFailure,
} from "@/server/identity/password-sign-in-limit";

import { sourceFiles } from "./helpers/source-files";

vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => {
    throw new Error("no database in unit tests");
  },
}));

const headersOf = (values: Record<string, string>) => ({
  get: (name: string) => values[name.toLowerCase()] ?? null,
});

describe("M1: security headers", () => {
  const headers = Object.fromEntries(
    securityHeaders({ supabaseUrl: "https://abc.supabase.co" }).map((h) => [h.key, h.value]),
  );

  it("sets the review's headers on every route", () => {
    expect(headers).toMatchObject({
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
      "Permissions-Policy": "camera=(self), geolocation=(self), microphone=(self)",
    });
  });

  it("sends the CSP as report-only, never enforced yet", () => {
    expect(headers["Content-Security-Policy-Report-Only"]).toBeTruthy();
    expect(headers["Content-Security-Policy"]).toBeUndefined();
  });

  it("locks framing, plugins, base and form targets, and allows what the app calls", () => {
    const csp = contentSecurityPolicy({ supabaseUrl: "https://abc.supabase.co/" });
    const directive = (name: string) =>
      csp
        .split("; ")
        .find((d) => d.startsWith(`${name} `))
        ?.split(" ")
        .slice(1) ?? [];
    expect(directive("frame-ancestors")).toEqual(["'none'"]);
    expect(directive("object-src")).toEqual(["'none'"]);
    expect(directive("base-uri")).toEqual(["'self'"]);
    expect(directive("form-action")).toEqual(["'self'"]);
    expect(directive("connect-src")).toEqual(
      expect.arrayContaining([
        "'self'",
        "https://abc.supabase.co",
        "wss://abc.supabase.co",
        "https://*.sentry.io",
        "https://api.maptiler.com",
      ]),
    );
    expect(directive("img-src")).toEqual(
      expect.arrayContaining([
        "'self'",
        "data:",
        "blob:",
        "https://abc.supabase.co",
        "https://api.maptiler.com",
      ]),
    );
    expect(directive("worker-src")).toContain("'self'");
    expect(directive("script-src")).not.toContain("'unsafe-eval'");
    expect(contentSecurityPolicy({ isDev: true })).toContain("'unsafe-eval'");
  });

  it("leaves out a Supabase URL that isn't http(s)", () => {
    const csp = contentSecurityPolicy({ supabaseUrl: "javascript:alert(1)" });
    expect(csp).not.toContain("javascript");
  });

  it("next.config.ts applies them to /:path* and keeps the service worker's own CSP", async () => {
    const { readFileSync } = await import("node:fs");
    const config = readFileSync("next.config.ts", "utf8");
    expect(config).toMatch(/source: "\/:path\*",\s*headers: securityHeaders\(/);
    expect(config).toContain("poweredByHeader: false");
    expect(config).toContain(`source: "/sw.js"`);
    expect(config).toContain("default-src 'self'; script-src 'self'; worker-src 'self'");
  });
});

describe("M2: password sign-in counter", () => {
  it("keys are hashes of a normalised address, never the address itself", () => {
    const key = passwordEmailKey("  Ada@Example.TEST ");
    expect(key).toBe(passwordEmailKey("ada@example.test"));
    expect(key).toMatch(/^email:[0-9a-f]{64}$/);
    expect(key).not.toContain("ada");
    expect(passwordIpKey("203.0.113.9")).toMatch(/^ip:[0-9a-f]{64}$/);
    expect(passwordIpKey("203.0.113.9")).not.toContain("203");
  });

  it("counts by x-real-ip only, with one local bucket off Vercel and none on it", () => {
    vi.stubEnv("VERCEL", "");
    expect(passwordLimitAddress(headersOf({ "x-real-ip": "203.0.113.9" }))).toBe("203.0.113.9");
    expect(passwordLimitAddress(headersOf({ "x-forwarded-for": "198.51.100.1" }))).toBe("local");
    vi.stubEnv("VERCEL", "1");
    expect(passwordLimitAddress(headersOf({ "x-forwarded-for": "198.51.100.1" }))).toBeNull();
    expect(passwordLimitAddress(headersOf({ "x-real-ip": "203.0.113.9" }))).toBe("203.0.113.9");
    vi.unstubAllEnvs();
  });

  it("fails closed: no address, or a counter that can't be read, refuses", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await beginPasswordSignIn("ada@example.test", null)).toBeNull();
    expect(await beginPasswordSignIn("ada@example.test", "local")).toBeNull();
    expect(await recordPasswordFailure("a0000000-0000-4000-8000-000000000001")).toBeNull();
    // The log line names the failure, never the address.
    for (const call of quiet.mock.calls) expect(call.join(" ")).not.toContain("ada@example.test");
    quiet.mockRestore();
  });

  it("the owners' email says what happened without an address, IP or password", async () => {
    const until = "11 Dec 2026, 14:30";
    const { text } = await renderEmail(
      <SignInLockedEmail
        organisationName="Adebayo Facility Services"
        failures={10}
        minutes={15}
        until={until}
        appUrl="https://ops.metaliratech.com"
      />,
    );
    expect(text).toContain("10 wrong passwords");
    // Re-review L-2: the lock ends by itself, and an owner's emailed sign-in pauses the solo path.
    expect(text).toContain("The lock ends by itself in 15 minutes");
    expect(text).toContain("pauses changing the company bank account on your own for 14 days");
    expect(text).toContain(until);
    expect(text).not.toMatch(/@|\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    expect(signInLockedSubject("Adebayo Facility Services")).toBe(
      "A manager login at Adebayo Facility Services was locked after many wrong passwords",
    );
    expect(signInLockedSubject(null)).toBe("A manager login was locked after many wrong passwords");
  });
});

describe("L2: errors in server logs", () => {
  it("errorSummary gives the name, the code and a scrubbed message", () => {
    const error = Object.assign(new Error("bank_account 0123456789 for ada@example.test failed"), {
      code: "23514",
    });
    const summary = errorSummary(error);
    expect(summary).toBe(`Error [23514]: bank_account ${FILTERED} for ${FILTERED} failed`);
    expect(errorSummary("a string")).toBe("unknown error");
    expect(errorSummary(Object.assign(new Error("x"), { code: "bad code;drop" }))).toBe("Error: x");
  });

  it("no server log line prints an error's raw message", () => {
    const offenders: string[] = [];
    for (const { file, text } of sourceFiles()) {
      if (!file.startsWith("src/server/")) continue;
      for (const match of text.matchAll(/console\.(?:error|warn|log|info)\(([^;]*?)\);/gs)) {
        const args = match[1] ?? "";
        if (/\b(?:error|err|e|cause)\.message\b/.test(args))
          offenders.push(`${file}: ${args.slice(0, 80)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("L3: scrubText and numbers with separators", () => {
  it.each([
    ["account 0123 456 789 rejected", `account ${FILTERED} rejected`],
    ["phone 0803-123-4567", `phone ${FILTERED}`],
    ["call (0803) 123 4567 now", `call ${FILTERED} now`],
    ["+234 803 123 4567", FILTERED],
    ["NIN 123.456.789.01", `NIN ${FILTERED}`],
    ["RSA PEN 1234 5678 9012", `RSA ${FILTERED}`],
    ["pin PEN-123456789012.", `pin ${FILTERED}.`],
    ["bvn 2234567890１", `bvn ${FILTERED}`],
  ])("hides %j", (input, expected) => {
    expect(scrubText(input)).toBe(expected);
  });

  it.each([
    "run 2026-12-11 to 2026-12-31",
    "at 2026-12-11T10:30:00Z",
    "row a0000000-1234-4567-8901-123456789012 failed",
    "net ₦1,234,567.89 and ₦ 12,345,678",
    "code MLAR1 on 3 rows, 12 skipped",
    "took 1234 ms",
  ])("keeps %j as it was", (input) => {
    expect(scrubText(input)).toBe(input);
  });
});
