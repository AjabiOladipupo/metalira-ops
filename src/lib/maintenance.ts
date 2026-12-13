/**
 * Slice AP.4: the maintenance page switch, as the proxy reads it (docs/ADMIN_PORTAL.md "What AP.4
 * built"). While an owner admin has it on, the customer app (/app), the worker app (/m) and the
 * sign-in, sign-up, join, onboarding and password pages show "We're updating Metalira Ops"
 * (/maintenance, HTTP 503). The admin portal, the cron jobs, the payment webhook, /legal, /auth
 * and the marketing pages stay up: they are outside these paths.
 *
 * The switch is read from public.platform_maintenance_state() with the publishable key (callable
 * signed out) at most every 30 seconds per server instance. If the read fails or times out the
 * app stays open (fail open, logged by name): a broken read must never take the whole app down.
 * App level only: the database functions don't refuse writes during maintenance.
 */

export interface MaintenanceState {
  active: boolean;
  message: string | null;
  endsAt: string | null;
}

export const MAINTENANCE_PATH = "/maintenance";
export const MAINTENANCE_CACHE_MS = 30_000;
const TIMEOUT_MS = 1_500;

const OFF: MaintenanceState = { active: false, message: null, endsAt: null };

/** The paths the maintenance page covers (the proxy's matcher, less the admin portal). */
export function isMaintenancePath(pathname: string): boolean {
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return false;
  return (
    pathname === "/app" ||
    pathname.startsWith("/app/") ||
    pathname === "/m" ||
    pathname.startsWith("/m/") ||
    ["/sign-in", "/sign-up", "/no-access", "/set-password"].includes(pathname) ||
    pathname.startsWith("/join/") ||
    pathname.startsWith("/onboard/")
  );
}

/** The function's row, or "off" for anything unexpected. */
export function parseMaintenance(body: unknown): MaintenanceState {
  const row = Array.isArray(body) ? body[0] : body;
  if (typeof row !== "object" || row === null) return OFF;
  const r = row as { active?: unknown; message?: unknown; ends_at?: unknown };
  if (r.active !== true) return OFF;
  return {
    active: true,
    message: typeof r.message === "string" ? r.message : null,
    endsAt: typeof r.ends_at === "string" ? r.ends_at : null,
  };
}

let cached: { at: number; state: MaintenanceState } | null = null;

/** For tests. */
export function resetMaintenanceCache(): void {
  cached = null;
}

/**
 * The switch, read at most every 30 seconds. Fails open: an error or a timeout counts as off and
 * is kept for the same 30 seconds, so a database outage costs one slow request per instance.
 */
export async function readMaintenance(
  env: { url: string; publishableKey: string } | null,
  fetchImpl: typeof fetch = fetch,
  now: number = Date.now(),
): Promise<MaintenanceState> {
  if (!env) return OFF;
  if (cached && now - cached.at < MAINTENANCE_CACHE_MS) {
    // A cached "on" that reached its end time turns off without a new read.
    const s = cached.state;
    if (s.active && s.endsAt && Date.parse(s.endsAt) <= now) return OFF;
    return s;
  }
  let state = OFF;
  try {
    const response = await fetchImpl(`${env.url}/rest/v1/rpc/platform_maintenance_state`, {
      method: "POST",
      headers: {
        apikey: env.publishableKey,
        "Content-Type": "application/json",
      },
      body: "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) {
      state = parseMaintenance(await response.json());
    } else {
      console.error("maintenance.read_failed:", `status ${response.status}`);
    }
  } catch (error) {
    console.error("maintenance.read_failed:", error instanceof Error ? error.name : "unknown");
  }
  cached = { at: now, state };
  return state;
}
