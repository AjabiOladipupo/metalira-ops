import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { billingOff, companyOffBy, hasAnyPack, type Access } from "@/lib/access";
import type { Modules } from "@/lib/modules";
import { canAccessHref } from "@/lib/nav";
import {
  currentSetupIndustry,
  isSetupIndustry,
  isStaffBand,
  type SetupAnswers,
} from "@/lib/setup/answers";
import {
  EMPTY_FACTS,
  buildChecklist,
  checklistKeys,
  isRealSite,
  type Checklist,
  type ChecklistFacts,
  type ChecklistInput,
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
  /**
   * Lira's `setup.progress` (slice 11.9) answers a person who asked, so a checklist they hid from
   * Home still counts; the Home card leaves this off.
   */
  ignoreDismissed?: boolean;
}

/**
 * The company's answers (the latest row), or null for a company that never answered. The kind of
 * organisation follows Settings > Company when that was changed since (slice 12.1).
 */
export async function loadSetupAnswers(
  supabase: Client,
  organisationId: string,
): Promise<SetupAnswers | null> {
  const { data, error } = await supabase
    .from("company_setup_answers")
    .select(
      "industry, staff_band, has_clients, sends_invoices, runs_payroll, organisations(industry)",
    )
    .eq("organisation_id", organisationId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read the setup answers (${error.code})`);
  if (!data) return null;
  if (!isSetupIndustry(data.industry) || !isStaffBand(data.staff_band)) return null;
  return {
    industry: currentSetupIndustry(data.industry, data.organisations?.industry),
    staffBand: data.staff_band,
    hasClients: data.has_clients,
    sendsInvoices: data.sends_invoices,
    runsPayroll: data.runs_payroll,
  };
}

/** Whether this person hid a Home checklist ('setup' is 11.5's, 'bill' and 'payroll' are 11.7's). */
export async function hasDismissed(
  supabase: Client,
  organisationId: string,
  userId: string,
  checklistKey: "setup" | "bill" | "payroll" = "setup",
): Promise<boolean> {
  const { data, error } = await supabase
    .from("setup_checklist_dismissals")
    .select("id")
    .eq("organisation_id", organisationId)
    .eq("user_id", userId)
    .eq("checklist_key", checklistKey)
    .limit(1);
  if (error) throw new Error(`Could not read the checklist setting (${error.code})`);
  return (data ?? []).length > 0;
}

/** 1 when the query returns a row, else 0: Home only needs to know whether anything exists. */
export async function exists(
  query: PromiseLike<{ data: unknown[] | null; error: { code?: string } | null }>,
  what: string,
): Promise<number> {
  const { data, error } = await query;
  if (error) throw new Error(`Could not read ${what} (${error.code})`);
  return (data ?? []).length > 0 ? 1 : 0;
}

/** Whether the company has each thing (1 or 0, never a full count), for the items in `keys` only. */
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
      exists(
        supabase.from("workers").select("id").eq("organisation_id", organisationId).limit(1),
        "workers",
      ).then((n) => {
        facts.people = n;
      }),
    );
  }
  if (want("roster")) {
    reads.push(
      exists(
        supabase
          .from("roster_publications")
          .select("id")
          .eq("organisation_id", organisationId)
          .limit(1),
        "published rosters",
      ).then((n) => {
        facts.rosters = n;
      }),
    );
  }
  if (want("clock_in")) {
    reads.push(
      exists(
        supabase.from("punches").select("id").eq("organisation_id", organisationId).limit(1),
        "clock-ins",
      ).then((n) => {
        facts.punches = n;
      }),
    );
  }
  if (want("site", "client", "contract")) {
    reads.push(
      (async () => {
        const { data, error } = await supabase
          .from("clients")
          .select("id")
          .eq("organisation_id", organisationId)
          .order("created_at", { ascending: true })
          .limit(1);
        if (error) throw new Error(`Could not read clients (${error.code})`);
        facts.clients = (data ?? []).length;
        facts.firstClientId = data?.[0]?.id ?? null;
      })(),
    );
  }
  if (want("contract")) {
    reads.push(
      exists(
        supabase.from("contracts").select("id").eq("organisation_id", organisationId).limit(1),
        "contracts",
      ).then((n) => {
        facts.contracts = n;
      }),
    );
  }
  if (want("invoice")) {
    reads.push(
      exists(
        supabase.from("invoices").select("id").eq("organisation_id", organisationId).limit(1),
        "invoices",
      ).then((n) => {
        facts.invoices = n;
      }),
    );
  }

  await Promise.all(reads);
  return facts;
}

/** What the setup checklist's reads found, before it is built (slice 11.9 shares this with Home). */
export type SetupRead =
  /** Not an owner, super admin or admin. */
  | { kind: "not_for_role" }
  /** The company never answered the first-day questions (an older company keeps its setup). */
  | { kind: "no_answers" }
  /** The person hid it from Home. */
  | { kind: "hidden" }
  | { kind: "ok"; answers: SetupAnswers; input: ChecklistInput };

/**
 * Reads what the setup checklist needs, role and answers first so a person it isn't for pays for
 * nothing more. Throws when a read fails.
 */
export async function readSetupChecklist(ctx: ChecklistContext): Promise<SetupRead> {
  if (!hasAnyPack(ctx.access, SETUP_CHECKLIST_ROLES)) return { kind: "not_for_role" };
  const answers = await loadSetupAnswers(ctx.supabase, ctx.organisationId);
  if (!answers) return { kind: "no_answers" };
  if (!ctx.ignoreDismissed && (await hasDismissed(ctx.supabase, ctx.organisationId, ctx.userId))) {
    return { kind: "hidden" };
  }

  const canOpen = (href: string) => canAccessHref(ctx.access, href, ctx.modules);
  // Read facts only for the items the answers give.
  const billing = !billingOff(ctx.access);
  const keys = checklistKeys(ctx.modules, answers, billing);
  const facts = await loadChecklistFacts(ctx.supabase, ctx.organisationId, keys);
  const offByCompany = {
    billing: companyOffBy(ctx.access, "invoices") === "company",
    projects: companyOffBy(ctx.access, "projects") === "company",
  };
  return {
    kind: "ok",
    answers,
    input: { answers, modules: ctx.modules, facts, billing, offByCompany, canOpen },
  };
}

/**
 * The checklist for this person, or null: not an owner, super admin or admin; the company never
 * answered the first-day questions (an older company keeps its setup); the person hid
 * it; or every item is done. Throws when a read fails.
 */
export async function loadSetupChecklist(ctx: ChecklistContext): Promise<Checklist | null> {
  const read = await readSetupChecklist(ctx);
  return read.kind === "ok" ? buildChecklist(read.input) : null;
}
