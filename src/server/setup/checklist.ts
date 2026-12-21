import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { hasAnyPack, type Access } from "@/lib/access";
import type { Modules } from "@/lib/modules";
import { canAccessHref } from "@/lib/nav";
import { isSetupIndustry, isStaffBand, type SetupAnswers } from "@/lib/setup/answers";
import {
  EMPTY_FACTS,
  buildChecklist,
  checklistKeys,
  isRealSite,
  type Checklist,
  type ChecklistFacts,
  type ChecklistKey,
} from "@/lib/setup/checklist";
import { NO_FIXED_SITE_NAME } from "@/lib/no-fixed-site";
import type { Database } from "@/types/db";

/**
 * Home's setup checklist reads (slice 11.5, docs/PHASE_11.md "11.5"): the company's first-day
 * answers, this person's "hide" and a count of what the company has, each read as the signed-in
 * person under their own RLS (never the secret key), and only for the items the company's answers
 * give and the person's role can open. Counts only: no name, amount of pay or personal number is
 * read. A read that fails throws, and the caller shows nothing (Home never waits on this).
 */

type Client = SupabaseClient<Database>;

/** Who sets a company up, and so sees the checklist. */
export const SETUP_CHECKLIST_ROLES = ["owner", "super_admin", "admin"] as const;

export interface ChecklistContext {
  supabase: Client;
  organisationId: string;
  userId: string;
  access: Access;
  modules: Modules;
}

/** The company's answers (the latest row), or null for a company that never answered. */
export async function loadSetupAnswers(
  supabase: Client,
  organisationId: string,
): Promise<SetupAnswers | null> {
  const { data, error } = await supabase
    .from("company_setup_answers")
    .select("industry, staff_band, sends_invoices, runs_payroll")
    .eq("organisation_id", organisationId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read the setup answers (${error.code})`);
  if (!data) return null;
  if (!isSetupIndustry(data.industry) || !isStaffBand(data.staff_band)) return null;
  return {
    industry: data.industry,
    staffBand: data.staff_band,
    sendsInvoices: data.sends_invoices,
    runsPayroll: data.runs_payroll,
  };
}

async function hasDismissed(
  supabase: Client,
  organisationId: string,
  userId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("setup_checklist_dismissals")
    .select("id")
    .eq("organisation_id", organisationId)
    .eq("user_id", userId)
    .limit(1);
  if (error) throw new Error(`Could not read the checklist setting (${error.code})`);
  return (data ?? []).length > 0;
}

async function count(
  query: PromiseLike<{ count: number | null; error: { code?: string } | null }>,
  what: string,
): Promise<number> {
  const { count: n, error } = await query;
  if (error) throw new Error(`Could not count ${what} (${error.code})`);
  return n ?? 0;
}

/** Counts of what the company has, for the items in `keys` only. */
export async function loadChecklistFacts(
  supabase: Client,
  organisationId: string,
  keys: readonly ChecklistKey[],
): Promise<ChecklistFacts> {
  const want = (...k: ChecklistKey[]) => k.some((key) => keys.includes(key));
  const facts: ChecklistFacts = { ...EMPTY_FACTS };
  const reads: Promise<void>[] = [];

  if (want("site")) {
    reads.push(
      (async () => {
        const { data, error } = await supabase
          .from("sites")
          .select("kind, name, address, geofence_set_at")
          .eq("organisation_id", organisationId)
          .neq("name", NO_FIXED_SITE_NAME)
          .limit(5);
        if (error) throw new Error(`Could not read sites (${error.code})`);
        facts.sites = (data ?? []).filter(isRealSite).length;
      })(),
    );
  }
  if (want("people")) {
    reads.push(
      count(
        supabase
          .from("workers")
          .select("id", { count: "exact", head: true })
          .eq("organisation_id", organisationId),
        "workers",
      ).then((n) => {
        facts.people = n;
      }),
    );
  }
  if (want("roster")) {
    reads.push(
      count(
        supabase
          .from("roster_publications")
          .select("id", { count: "exact", head: true })
          .eq("organisation_id", organisationId),
        "published rosters",
      ).then((n) => {
        facts.rosters = n;
      }),
    );
  }
  if (want("clock_in")) {
    reads.push(
      count(
        supabase
          .from("punches")
          .select("id", { count: "exact", head: true })
          .eq("organisation_id", organisationId),
        "clock-ins",
      ).then((n) => {
        facts.punches = n;
      }),
    );
  }
  if (want("site", "client", "contract")) {
    reads.push(
      (async () => {
        const {
          data,
          count: n,
          error,
        } = await supabase
          .from("clients")
          .select("id", { count: "exact" })
          .eq("organisation_id", organisationId)
          .order("created_at", { ascending: true })
          .limit(1);
        if (error) throw new Error(`Could not read clients (${error.code})`);
        facts.clients = n ?? 0;
        facts.firstClientId = data?.[0]?.id ?? null;
      })(),
    );
  }
  if (want("contract")) {
    reads.push(
      count(
        supabase
          .from("contracts")
          .select("id", { count: "exact", head: true })
          .eq("organisation_id", organisationId),
        "contracts",
      ).then((n) => {
        facts.contracts = n;
      }),
    );
  }
  if (want("invoice")) {
    reads.push(
      count(
        supabase
          .from("invoices")
          .select("id", { count: "exact", head: true })
          .eq("organisation_id", organisationId),
        "invoices",
      ).then((n) => {
        facts.invoices = n;
      }),
    );
  }

  await Promise.all(reads);
  return facts;
}

/**
 * The checklist for this person, or null: not an owner, super admin or admin; the company never
 * answered the first-day questions (an older company keeps its setup as it was); the person hid
 * it; or every item is done. Throws when a read fails.
 */
export async function loadSetupChecklist(ctx: ChecklistContext): Promise<Checklist | null> {
  if (!hasAnyPack(ctx.access, SETUP_CHECKLIST_ROLES)) return null;
  const answers = await loadSetupAnswers(ctx.supabase, ctx.organisationId);
  if (!answers) return null;
  if (await hasDismissed(ctx.supabase, ctx.organisationId, ctx.userId)) return null;

  const canOpen = (href: string) => canAccessHref(ctx.access, href, ctx.modules);
  // Read facts only for the items the answers give.
  const keys = checklistKeys(ctx.modules, answers);
  const facts = await loadChecklistFacts(ctx.supabase, ctx.organisationId, keys);
  return buildChecklist({ answers, modules: ctx.modules, facts, canOpen });
}
