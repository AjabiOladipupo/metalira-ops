/**
 * The company a request was made for (slice 13.15, docs/PHASE_13.md). The browser gate
 * (src/components/shell/company-watch.tsx) adds it to every request from /app that could save
 * something; the proxy and `getSession()` refuse when it isn't the company the person is in.
 *
 * It only ever refuses. A request never runs in the company named here, so naming another one
 * gains nothing. No header (a tab from before the deploy, the worker app) is let through.
 */
export const COMPANY_HEADER = "x-mo-company";
/** Sent while the person changes company or signs out: the page they leave says nothing. */
export const NO_COMPANY = "none";
/** On the proxy's 409: the company the browser is in now. */
export const COMPANY_NOW_HEADER = "x-mo-company-now";
/**
 * Asks the proxy to leave the answer to `getSession()`. Sent when the proxy's cookie names a
 * company the person isn't in (they were removed from it), which only the session can tell.
 */
export const COMPANY_ASK_SESSION_HEADER = "x-mo-company-ask-session";

export const WRONG_COMPANY =
  "This page is for another company than the one you're now in. Nothing was saved. Reload the page, then make the change again.";

export type CompanyVerdict = "same" | "differs" | "missing";

export function companyVerdict(
  header: string | null | undefined,
  current: string | null | undefined,
): CompanyVerdict {
  if (header === null || header === undefined) return "missing";
  if (header === NO_COMPANY) return "same";
  return current && header.toLowerCase() === current.toLowerCase() ? "same" : "differs";
}

export type ProxyVerdict =
  { kind: "pass" } | { kind: "refuse"; now: string } | { kind: "count-missing" };

const SWITCH_PATH = "/app/switch-company";

/**
 * The first look, before anything runs: it knows only the cookie, so it refuses early where the
 * cookie is plain about it and leaves the rest to `getSession()`, which decides.
 */
export function proxyCompanyVerdict(request: {
  method: string;
  pathname: string;
  header: string | null;
  askSession: boolean;
  chosen: string | undefined;
}): ProxyVerdict {
  const { method, pathname, header, chosen } = request;
  if (["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) return { kind: "pass" };
  if (pathname !== "/app" && !pathname.startsWith("/app/")) return { kind: "pass" };
  if (pathname === SWITCH_PATH) return { kind: "pass" };
  const verdict = companyVerdict(header, chosen);
  if (verdict === "missing") return { kind: "count-missing" };
  if (verdict === "differs" && chosen && !request.askSession) {
    return { kind: "refuse", now: chosen };
  }
  return { kind: "pass" };
}
