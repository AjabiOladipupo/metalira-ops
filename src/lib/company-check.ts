/**
 * The company a request was made for (slice 13.15, docs/PHASE_13.md). The browser gate
 * (src/components/shell/company-watch.tsx) adds it to every request from /app that could save
 * something; `getSession()` gives such a request no company when it isn't the active one, so
 * nothing is saved.
 *
 * It only ever refuses. A request never runs in the company named here, so naming another one
 * gains nothing. No header (a tab from before the deploy, the worker app) is let through.
 */
export const COMPANY_HEADER = "x-mo-company";
/**
 * Sent while the person changes company or signs out. Never the active company, so a save pressed
 * meanwhile is refused; switching and signing out don't need an active company.
 */
export const NO_COMPANY = "none";

export const WRONG_COMPANY =
  "This page is for another company than the one you're now in. Nothing was saved. Switch back to that company, or reload the page, then make the change again.";

export type CompanyVerdict = "same" | "differs" | "missing";

export function companyVerdict(
  header: string | null | undefined,
  active: string | null | undefined,
): CompanyVerdict {
  if (header === null || header === undefined) return "missing";
  return active && header.toLowerCase() === active.toLowerCase() ? "same" : "differs";
}

/**
 * A request that could save something in the manager app without saying for which company: a tab
 * from before the deploy. Let through for now and counted (src/proxy.ts), so refusing them can be
 * decided later. The switch route names its company itself.
 */
export function saysNoCompany(method: string, pathname: string, header: string | null): boolean {
  return (
    header === null &&
    !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase()) &&
    (pathname === "/app" || pathname.startsWith("/app/")) &&
    pathname !== "/app/switch-company"
  );
}
