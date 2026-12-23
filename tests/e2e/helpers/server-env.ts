/**
 * Server-only settings for the app under test (playwright.config.ts `webServer.env`). Kept under
 * tests/ because they name server secrets, which app code outside src/server/ never does
 * (tests/unit/secret-key-boundary.test.ts, pii-key-boundary.test.ts).
 *
 * - SUPABASE_SECRET_KEY: the LOCAL stack's own key (a fixed development value), only when the
 *   app is built against that local stack. Worker sign-in and invite links need it.
 * - PII_ENCRYPTION_KEY: a throwaway key for PIN hashing, unless the environment sets one.
 * - METALIRA_TEST_BANK_LOOKUP: the app runs as a production build, which would refuse account
 *   name lookups without provider keys; this lets it use the deterministic test resolver
 *   (slice 2.3b). Ignored on Vercel production.
 * - METALIRA_TEST_EMAIL_SINK: the local stack's Mailpit, so client billing emails (slice 6.3: the
 *   invoice with its PDF) land where a spec can read them. Only when the app runs against the
 *   local stack; src/server/email/send.ts honours it only at a loopback address, never on Vercel.
 * - PHONE_ALERTS_PRIVATE_KEY: a throwaway key, so phone alerts can be turned on (slice 14.5), and
 *   PHONE_ALERTS_TEST_PUSH, which sends an alert for a made-up "e2e-<port>" device to that port on
 *   this machine instead of a push service. src/server/alerts/send.ts ignores it on Vercel.
 * - CRON_SECRET: a fixed test value, so a spec can run a job as Vercel does (slice ML.2).
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";

/** Protects nothing: only the app under test, on this machine, has it. */
export const TEST_CRON_SECRET = "test-only-cron-secret";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function localStatus(
  appSupabaseUrl: string | undefined,
): Record<string, string | undefined> | null {
  if (!appSupabaseUrl) return null;
  try {
    if (!LOCAL_HOSTS.has(new URL(appSupabaseUrl).hostname)) return null;
  } catch {
    return null;
  }
  const cli = path.join(process.cwd(), "node_modules", "supabase", "dist", "supabase.js");
  if (!existsSync(cli)) return null;
  try {
    const out = execFileSync(process.execPath, [cli, "status", "-o", "json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 60_000,
    });
    const status = JSON.parse(out.slice(out.indexOf("{"))) as Record<string, string | undefined>;
    return status.API_URL === appSupabaseUrl ? status : null;
  } catch {
    return null;
  }
}

function localMailSink(appSupabaseUrl: string | undefined): Record<string, string> {
  const status = localStatus(appSupabaseUrl);
  const url = status?.MAILPIT_URL ?? status?.INBUCKET_URL;
  return url ? { METALIRA_TEST_EMAIL_SINK: url, METALIRA_E2E: "1" } : {};
}

function localSecretKey(appSupabaseUrl: string | undefined): Record<string, string> {
  if (!appSupabaseUrl) return {};
  try {
    if (!LOCAL_HOSTS.has(new URL(appSupabaseUrl).hostname)) return {};
  } catch {
    return {};
  }
  const cli = path.join(process.cwd(), "node_modules", "supabase", "dist", "supabase.js");
  if (!existsSync(cli)) return {};
  try {
    const out = execFileSync(process.execPath, [cli, "status", "-o", "json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 60_000,
    });
    const status = JSON.parse(out.slice(out.indexOf("{"))) as Record<string, string | undefined>;
    const secret = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
    return status.API_URL === appSupabaseUrl && secret ? { SUPABASE_SECRET_KEY: secret } : {};
  } catch {
    return {};
  }
}

export function appServerEnv(appSupabaseUrl: string | undefined): Record<string, string> {
  // Only the main process starts the web server; test workers load the config too.
  if (process.env.TEST_WORKER_INDEX !== undefined) return {};
  return {
    ...localSecretKey(appSupabaseUrl),
    ...localMailSink(appSupabaseUrl),
    PII_ENCRYPTION_KEY: process.env.PII_ENCRYPTION_KEY ?? randomBytes(32).toString("base64"),
    METALIRA_TEST_BANK_LOOKUP: "1",
    PHONE_ALERTS_PRIVATE_KEY: randomBytes(32).toString("base64url"),
    PHONE_ALERTS_TEST_PUSH: "1",
    CRON_SECRET: TEST_CRON_SECRET,
  };
}
