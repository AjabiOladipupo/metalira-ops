import "server-only";

import { cookies } from "next/headers";

import { OPEN_COMPANY_COOKIE } from "@/lib/company-tab";

import { ACTIVE_ORG_COOKIE, ACTIVE_ORG_COOKIE_OPTIONS } from "./active-org";

/**
 * The company the browser is working in (slice 13.14): the httpOnly preference the server reads,
 * and a twin the page can read, so a tab still showing another company can tell. The server never
 * acts on the twin, and neither gives access to anything. Always set and removed together (the
 * proxy adds a missing twin once, for a choice made before 13.14).
 */
export async function rememberCompany(organisationId: string): Promise<void> {
  const store = await cookies();
  store.set(ACTIVE_ORG_COOKIE, organisationId, ACTIVE_ORG_COOKIE_OPTIONS);
  store.set(OPEN_COMPANY_COOKIE, organisationId, { ...ACTIVE_ORG_COOKIE_OPTIONS, httpOnly: false });
}

export async function forgetCompany(): Promise<void> {
  const store = await cookies();
  store.delete(ACTIVE_ORG_COOKIE);
  store.delete(OPEN_COMPANY_COOKIE);
}
