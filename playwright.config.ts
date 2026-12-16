import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import { defineConfig, devices } from "@playwright/test";

import { appServerEnv } from "./tests/e2e/helpers/server-env";

const PORT = Number(process.env.PORT ?? 3000);
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`;

/**
 * Public Supabase settings for the app under test. Uses NEXT_PUBLIC_SUPABASE_* when set,
 * otherwise reads the local stack (`pnpm db:start`) through `supabase status`. With neither,
 * the app builds without Supabase and the specs that need it skip themselves.
 */
function supabasePublicEnv(): Record<string, string> {
  if (process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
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
    const url = status.API_URL;
    const key = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
    return url && key
      ? { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key }
      : {};
  } catch {
    return {};
  }
}

// Set once in the main process; test workers inherit it, so they skip the status call.
Object.assign(process.env, supabasePublicEnv());

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL, trace: "on-first-retry" },
  projects: [
    {
      name: "mobile-390",
      use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 } },
    },
    {
      name: "desktop-1440",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
  // Tests run against a production build so first-visit compile time never causes timeouts.
  // Locally, an already running server on the same port (e.g. `pnpm dev`) is reused.
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: `pnpm build && pnpm start --port ${PORT}`,
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 240_000,
        // Email links in tests must come back to this server, whatever the port. Worker sign-in
        // needs server-only settings too (tests/e2e/helpers/server-env.ts).
        env: {
          NEXT_PUBLIC_APP_URL: baseURL,
          // The worker app's offline queue drains with a test sender and exposes test hooks
          // (slice 3.4, tests/e2e/offline.spec.ts). Never set outside the test build.
          NEXT_PUBLIC_OFFLINE_TEST_SENDER: "1",
          // Lira (docs/LIRA_STAGE_1.md) never calls a model in tests: no key, so "not connected".
          LIRA_MODEL_API_KEY: "",
          // Lira's card specs (slice L2.2) use a scripted model instead, only for a browser that
          // sends the test cookie (src/server/lira/test-model.ts). Never set outside the test build.
          LIRA_TEST_MODEL: "1",
          // Lira for crew supervisors (slice L2.21) is behind a server-only flag, off in
          // production until the owner turns it on; the test build turns it on.
          LIRA_SUPERVISORS: "1",
          // Client billing email (slice 6.3) goes to the local Mailpit; the platform ceiling
          // (60 a day on Resend Free) would count every spec and retry together, so it is lifted.
          // The per-company and per-client caps still apply (tests/e2e/invoice-send.spec.ts).
          BILLING_EMAIL_PLATFORM_CAP: "100000",
          // Slice AP.4: the maintenance page covers only a browser with the test cookie, so its
          // spec never takes the app down for the others (src/server/ops/maintenance.ts).
          METALIRA_MAINTENANCE_TEST: "1",
          // Slice GS.1: "Continue with Google" shows only for a browser with the test cookie, so
          // its spec sees it on while the others see it off (src/server/identity/google.ts).
          GOOGLE_SIGN_IN_TEST: "1",
          ...appServerEnv(process.env.NEXT_PUBLIC_SUPABASE_URL),
        },
      },
});
