import "server-only";

import { canAccessHref } from "@/lib/nav";
import { getActiveCompany } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";

/**
 * Whether the signed-in manager may open each of `hrefs` (slice 11.3): their packs and areas allow
 * the page and its module is on for the company. An empty screen draws a button to another screen
 * only when this is true, so nobody is sent to a page that refuses them. Render only; the page
 * you reach checks again. Call inside the page's RouteGate or Suspense (it reads the session).
 */
export async function canOpenPages<const H extends string>(
  ...hrefs: H[]
): Promise<Record<H, boolean>> {
  const [session, company] = await Promise.all([getPageSession(), getActiveCompany()]);
  const access = session?.active?.access;
  const out = {} as Record<H, boolean>;
  for (const href of hrefs) {
    out[href] = access && company ? canAccessHref(access, href, company.modules) : false;
  }
  return out;
}
