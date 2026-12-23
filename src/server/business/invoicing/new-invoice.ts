import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { hasAnyPack, type Access } from "@/lib/access";
import { shownIn, type AppMode } from "@/lib/app-mode";
import { newInvoiceRoutes, type NewInvoiceRoute } from "@/lib/billing/new-invoice";
import type { Modules } from "@/lib/modules";
import { canAccessHref } from "@/lib/nav";
import { PROJECT_RUNNERS } from "@/lib/projects";
import { COST_WRITERS } from "@/lib/revenue/costs";
import type { Database } from "@/types/db";

import { isServicesCompany } from "./deposits-data";
import { INVOICE_DRAFTERS } from "./invoices";

/**
 * Slice 13.6: the facts behind "New invoice" (src/lib/billing/new-invoice.ts), read as the person
 * under RLS and only for a route they could take. A read that fails leaves its route out and never
 * stops the page: every route is also reachable from its own screen.
 */
export async function loadNewInvoiceRoutes(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  options: { access: Access; modules: Modules; appMode: AppMode; today: string },
): Promise<NewInvoiceRoute[]> {
  const { access, modules, appMode, today } = options;
  if (!hasAnyPack(access, INVOICE_DRAFTERS)) return [];
  const opens = (href: string) => canAccessHref(access, href, modules);
  const runsProjects = opens("/app/projects") && hasAnyPack(access, PROJECT_RUNNERS);
  const [services, deposits, contracts, projects] = await Promise.all([
    isServicesCompany(supabase, organisationId),
    supabase
      .from("invoices")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("kind", "deposit")
      .eq("lifecycle", "posted")
      .limit(1),
    supabase
      .from("contracts")
      .select("id, client_id")
      .eq("organisation_id", organisationId)
      .eq("status", "active")
      .eq("type", "per_job")
      .lte("go_live_date", today)
      .limit(2),
    runsProjects
      ? supabase
          .from("projects")
          .select("id")
          .eq("organisation_id", organisationId)
          .eq("project_type", "client")
          .neq("status", "cancelled")
          .limit(1)
      : null,
  ]);
  for (const r of [deposits, contracts, projects]) {
    if (r?.error) console.error(`new_invoice.read_failed: ${r.error.code}`);
  }
  return newInvoiceRoutes({
    canDraft: true,
    opensReadyToBill: opens("/app/unbilled"),
    services,
    depositPosted: (deposits.data?.length ?? 0) > 0,
    jobContracts: (contracts.data ?? [])
      .map((c) => ({ clientId: c.client_id, contractId: c.id }))
      .filter((c) => opens(`/app/clients/${c.clientId}/contracts/${c.contractId}/jobs/new`)),
    clientProjects: (projects?.data?.length ?? 0) > 0,
    logsCosts:
      hasAnyPack(access, COST_WRITERS) && opens("/app/costs") && shownIn(appMode, "/app/costs"),
  });
}
