/**
 * Response headers for every route (slice 9.0, security review M1), read by next.config.ts. Pure,
 * so tests/unit/security-headers.test.ts checks them without a build.
 *
 * The Content Security Policy is sent as Content-Security-Policy-Report-Only first: browsers
 * report what it would block (in the console) and block nothing, so the service worker, the
 * geofence map and the selfie camera keep working while a preview run shows what the app really
 * loads. Enforcing it is a follow-up (docs/PHASE_9.md "What 9.0 built"). It has no nonce: Next 16
 * puts a nonce on its scripts only on dynamically rendered pages, and this app prerenders shells
 * (cacheComponents, partial prerendering), whose scripts could never carry one.
 */

export interface SecurityHeader {
  key: string;
  value: string;
}

export interface SecurityHeaderOptions {
  /** NEXT_PUBLIC_SUPABASE_URL: the browser uploads to Storage and opens signed links there. */
  supabaseUrl?: string | undefined;
  /** Development needs 'unsafe-eval' for React's error overlays. */
  isDev?: boolean;
}

/** The origin of a URL, or null when it isn't an http(s) URL. */
function origin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/** Sentry's ingest hosts (the browser SDK posts errors there) and MapTiler (geofence tiles). */
const SENTRY = "https://*.sentry.io";
const MAPTILER = "https://api.maptiler.com";

export function contentSecurityPolicy({
  supabaseUrl,
  isDev = false,
}: SecurityHeaderOptions = {}): string {
  const supabase = origin(supabaseUrl);
  const supabaseWs = supabase ? supabase.replace(/^http/, "ws") : null;
  const list = (...items: (string | null | false)[]) => items.filter(Boolean).join(" ");
  const directives = [
    "default-src 'self'",
    // Next's inline bootstrap scripts carry no nonce on prerendered shells (see above).
    `script-src ${list("'self'", "'unsafe-inline'", isDev && "'unsafe-eval'")}`,
    "style-src 'self' 'unsafe-inline'",
    // Signed Storage links (logos, selfies, incident photos), QR codes as data URLs, camera
    // previews as blobs, map tiles.
    `img-src ${list("'self'", "data:", "blob:", supabase, MAPTILER)}`,
    "font-src 'self' data:",
    `connect-src ${list("'self'", supabase, supabaseWs, SENTRY, MAPTILER)}`,
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  return directives.join("; ");
}

/**
 * Slice 14.4a: voice notes in team chat need the microphone, for this app's own pages only. A page keeps
 * the policy of the address it was first loaded from while the person moves about the app without a
 * reload, so "chat pages only" would leave out anyone who came to a chat from Home or from signing in.
 * The browser still asks the person, and the app asks only when they press the microphone.
 * next.config.ts keeps it off for the admin portal and the public ID card page.
 */
export const PERMISSIONS = "camera=(self), geolocation=(self), microphone=(self)";
export const PERMISSIONS_NO_MICROPHONE = "camera=(self), geolocation=(self), microphone=()";

/**
 * Headers for `/:path*`. Token pages (the cancel link, the phase accept link, invites) also set
 * their own no-referrer meta, which is stricter than the Referrer-Policy here.
 */
export function securityHeaders(options: SecurityHeaderOptions = {}): SecurityHeader[] {
  return [
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
    { key: "Permissions-Policy", value: PERMISSIONS },
    { key: "Content-Security-Policy-Report-Only", value: contentSecurityPolicy(options) },
  ];
}
