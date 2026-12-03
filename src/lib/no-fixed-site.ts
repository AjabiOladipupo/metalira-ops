/**
 * "No fixed site" (Freelancer pack FP.2, docs/FREELANCER_PACK.md decision b). A services company
 * (`organisations.business_type = 'services'`) records jobs and invoices them without a site: the
 * database gives each client one hidden placeholder site with this name and puts the job there
 * (migration 20261202100000_freelancer_no_site). RLS hides it from every site list, so the screens
 * never see it; the unbilled queue and invoices read through definer functions, so they do, and
 * use these helpers to leave its name out. No real site may take this name (the database checks).
 */

export const NO_FIXED_SITE_NAME = "No fixed site";

/** True for the placeholder's name, as the database stores it. */
export function isNoFixedSite(name: string): boolean {
  return name === NO_FIXED_SITE_NAME;
}

/** " · Apapa Warehouse 3" after an invoice line's description, or nothing for the placeholder. */
export function siteSuffix(name: string): string {
  return isNoFixedSite(name) ? "" : ` · ${name}`;
}

/** A contract's site names to show, without the placeholder. */
export function visibleSiteNames(sites: readonly { name: string }[]): string[] {
  return sites.map((s) => s.name).filter((name) => !isNoFixedSite(name));
}
