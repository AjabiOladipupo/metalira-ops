/**
 * Auth routes and the pure decisions around them. Isomorphic: used by src/proxy.ts, server
 * actions, route handlers and unit tests.
 */

export const SIGN_IN_PATH = "/sign-in";
export const SIGN_UP_PATH = "/sign-up";
export const CHECK_EMAIL_PATH = "/check-email";
export const NO_ACCESS_PATH = "/no-access";
export const APP_HOME_PATH = "/app";
/** Slice 4.3b: the pages of a manager limited to branches. */
export const BRANCH_HOME_PATH = "/branch";
/**
 * Where a manager chooses their password after an email link (slice 1.13). A password counts
 * only once chosen after the address was confirmed; until then the app sends them here.
 */
export const SET_PASSWORD_PATH = "/set-password";
/** The worker app (phone PWA). Workers sign in with company code, staff ID and PIN. */
export const WORKER_HOME_PATH = "/m";
export const WORKER_SIGN_IN_PATH = "/m/sign-in";
/** Invite links: /m/invite/<token>. */
export const WORKER_INVITE_PATH = "/m/invite";
/**
 * The worker app's offline screen (slice 3.4): static, no personal data, precached by the
 * service worker, which may fetch it before anyone has signed in.
 */
export const WORKER_OFFLINE_PATH = "/m/offline";
/**
 * The page a patrol checkpoint's QR code opens, /m/checkpoint#<token> (slice 3.8): static and
 * session-free like the offline screen (the token is in the fragment, read on the phone), so the
 * proxy lets it through signed out and the service worker can precache it.
 */
export const WORKER_CHECKPOINT_PATH = "/m/checkpoint";
/**
 * The worker's incident report screen (slice L2.17): static and session-free like the checkpoint
 * page, so the service worker precaches it and a guard can report with no network. The page asks
 * the server who is signed in (or uses the phone's last signed-in worker) and queues the report.
 */
export const WORKER_INCIDENT_PATH = "/m/incident";
/**
 * The shared clock-in tablet (slice 3.4): static and session-free like the checkpoint page, so it
 * works with no network. A tablet proves itself to /api/tablet with its own secret.
 */
export const WORKER_TABLET_PATH = "/m/tablet";
/** The worker's chat, and the static page shown for it with no network (slice 14.2). */
export const WORKER_CHAT_PATH = "/m/chat";
export const WORKER_CHAT_OFFLINE_PATH = "/m/chat/offline";
/**
 * user_metadata key for the path the sign-up confirmation email links back to. The template
 * (supabase/templates/confirmation.html) reads it as `{{ .Data.next_path }}`; the confirm route
 * still passes it through safeNextPath, so a value set through the Auth API directly can only
 * lead inside the app.
 */
export const NEXT_PATH_KEY = "next_path";
/** Team (manager) invite links: /join/<token> (slice 1.12). */
export const TEAM_JOIN_PATH = "/join";

/**
 * A worker's login is a Supabase Auth user marked in `app_metadata` (which only the server's
 * secret key can write), so the proxy can tell a worker session from a manager's without a
 * database read. Roles are still checked next to the data and by RLS.
 */
export const WORKER_LOGIN_MARK = { key: "login", value: "worker" } as const;

/** True when a JWT's `app_metadata` claim marks a worker login. */
export function isWorkerAppMetadata(appMetadata: unknown): boolean {
  return (
    typeof appMetadata === "object" &&
    appMetadata !== null &&
    (appMetadata as Record<string, unknown>)[WORKER_LOGIN_MARK.key] === WORKER_LOGIN_MARK.value
  );
}

/** Pages for signed-out managers. A signed-in visitor is sent on to the app instead. */
const SIGNED_OUT_ONLY = new Set([SIGN_IN_PATH, SIGN_UP_PATH]);

function isProtected(pathname: string): boolean {
  return pathname === APP_HOME_PATH || pathname.startsWith(`${APP_HOME_PATH}/`);
}

/** A team invite page, /join/<64 hex characters>: where an invited manager signs in or up. */
function isTeamJoin(pathname: string): boolean {
  return /^\/join\/[0-9a-f]{64}$/.test(pathname);
}

/** A self-onboarding invite page, /onboard/<64 hex characters> (slice U.4). */
function isOnboardingInvite(pathname: string): boolean {
  return /^\/onboard\/[0-9a-f]{64}$/.test(pathname);
}

function isWorkerApp(pathname: string): boolean {
  return pathname === WORKER_HOME_PATH || pathname.startsWith(`${WORKER_HOME_PATH}/`);
}

/** Worker pages anyone may open: sign-in, invite links, the offline and checkpoint screens. */
function isWorkerPublic(pathname: string): boolean {
  return (
    pathname === WORKER_SIGN_IN_PATH ||
    pathname === WORKER_OFFLINE_PATH ||
    pathname === WORKER_CHECKPOINT_PATH ||
    pathname === WORKER_INCIDENT_PATH ||
    pathname === WORKER_TABLET_PATH ||
    pathname === WORKER_CHAT_OFFLINE_PATH ||
    pathname.startsWith(`${WORKER_INVITE_PATH}/`)
  );
}

/**
 * A same-site path to send the user to after signing in, or `fallback`. Blocks open redirects:
 * only a single leading slash is allowed (no `//host`, `/\host` or scheme), no control
 * characters, and the path must stay inside the manager app (or be a team invite page, so an
 * invited manager comes back to their invite after signing in or confirming their email).
 */
export function safeNextPath(
  value: string | null | undefined,
  fallback: string = APP_HOME_PATH,
): string {
  if (!value || value.length > 512) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return fallback;
  if (/\p{Cc}/u.test(value)) return fallback;

  let url: URL;
  try {
    url = new URL(value, "http://n.invalid");
  } catch {
    return fallback;
  }
  if (url.origin !== "http://n.invalid") return fallback;
  if (
    !isProtected(url.pathname) &&
    !isTeamJoin(url.pathname) &&
    !isOnboardingInvite(url.pathname) &&
    url.pathname !== SET_PASSWORD_PATH
  ) {
    return fallback;
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Where an emailed auth link lands the user. The link carries `next` itself (sign-up
 * confirmation, PKCE callback), or `redirect_to`: the magic-link template passes Supabase's
 * `{{ .RedirectTo }}` through, which is the `emailRedirectTo` the app asked for
 * (`…/auth/callback?next=…`) or, when that was not on the project's allow list, the Site URL.
 * Only the path in its `next` is used, never its origin, and it goes through safeNextPath.
 */
export function emailLinkNextPath(params: URLSearchParams): string {
  const next = params.get("next");
  if (next !== null) return safeNextPath(next);

  const redirectTo = params.get("redirect_to");
  if (!redirectTo || redirectTo.length > 1024) return APP_HOME_PATH;
  try {
    return safeNextPath(new URL(redirectTo).searchParams.get("next"));
  } catch {
    return APP_HOME_PATH;
  }
}

export type ProxyDecision = { type: "next" } | { type: "redirect"; location: string };

/**
 * The optimistic check the proxy makes on every matched request. It only knows whether the
 * request carries a valid session and whether that session is a worker login; roles and
 * organisations are checked again next to the data (src/server/identity/session.ts,
 * worker-session.ts) and by row-level security.
 *
 * - Manager app (/app) and team invites (/join): signed out goes to /sign-in (the invite page
 *   itself is public); a worker session goes to the worker app.
 * - Worker app (/m): signed out goes to /m/sign-in, except sign-in, invite links and the
 *   offline screen; a worker
 *   who is already signed in skips /m/sign-in.
 */
export function proxyDecision(
  pathname: string,
  search: string,
  hasUser: boolean,
  isWorker = false,
  needsPassword = false,
): ProxyDecision {
  if (isWorkerApp(pathname)) {
    if (!hasUser && !isWorkerPublic(pathname)) {
      return { type: "redirect", location: WORKER_SIGN_IN_PATH };
    }
    if (hasUser && isWorker && pathname === WORKER_SIGN_IN_PATH) {
      return { type: "redirect", location: WORKER_HOME_PATH };
    }
    return { type: "next" };
  }
  if (
    hasUser &&
    isWorker &&
    (isProtected(pathname) || SIGNED_OUT_ONLY.has(pathname) || isTeamJoin(pathname))
  ) {
    return { type: "redirect", location: WORKER_HOME_PATH };
  }
  if (!hasUser && isProtected(pathname)) {
    const next = `${pathname}${search}`;
    const location =
      next === APP_HOME_PATH
        ? SIGN_IN_PATH
        : `${SIGN_IN_PATH}?next=${encodeURIComponent(safeNextPath(next))}`;
    return { type: "redirect", location };
  }
  // A manager whose token carries no password_set_at (slice 1.13) chooses a password first.
  // Optimistic: the set-password page and the actions check again with the Auth server.
  if (hasUser && !isWorker && needsPassword && isProtected(pathname)) {
    return {
      type: "redirect",
      location: `${SET_PASSWORD_PATH}?next=${encodeURIComponent(safeNextPath(`${pathname}${search}`))}`,
    };
  }
  if (hasUser && SIGNED_OUT_ONLY.has(pathname)) {
    return { type: "redirect", location: safeNextPath(new URLSearchParams(search).get("next")) };
  }
  return { type: "next" };
}
