import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { activationFixLink, type ActivationCode } from "@/lib/activation";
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
  type NeedsStep,
} from "@/lib/setup/checklist";
import { NO_FIXED_SITE_NAME } from "@/lib/no-fixed-site";
import { loadActivationPlan } from "@/server/business/activation-data";
import { sayWith, type CompanyWords } from "@/lib/words";
import { readAllPages } from "@/server/supabase/read-all";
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
  /** The company's own words (slice 12.5); left out, the app's. */
  words?: CompanyWords;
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

/** Active workers with no PIN set and no unused invite still in date (the Invites page's count). */
async function countNotInvited(supabase: Client, organisationId: string): Promise<number> {
  const now = new Date();
  const { data, error } = await readAllPages(
    (after, limit) => {
      let q = supabase
        .from("workers")
        .select("id, worker_credentials(pin_set_at), worker_invites(expires_at)")
        .eq("organisation_id", organisationId)
        .eq("status", "active")
        .is("worker_invites.used_at", null)
        .is("worker_invites.revoked_at", null);
      if (after !== null) q = q.gt("id", after);
      return q.order("id", { ascending: true }).limit(limit);
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read worker app invites (${error.code})`);
  return data.filter((w) => {
    // One credential a worker: the API may return it alone or in a list.
    const signedUp = [w.worker_credentials].flat().some((c) => c?.pin_set_at);
    const invited = w.worker_invites.some((i) => new Date(i.expires_at) > now);
    return !signedUp && !invited;
  }).length;
}

/**
 * The activation checks in the order a new company meets them: who it needs, what it charges, then
 * the rest (slice 13.1).
 */
const NEEDS_ORDER: readonly ActivationCode[] = [
  "MLCT6",
  "MLCT4",
  "MLCT5",
  "MLCT9",
  "MLCT3",
  "MLCT8",
  "MLCT2",
  "MLCT7",
];

/**
 * What stands between this company and a roster with shifts to fill, while it has no open post: the
 * first unfinished part of its draft contract (from the activate page's own checks), or, with
 * Clients and billing off or only an office set up, a post at the office.
 */
async function loadNeedsStep(
  supabase: Client,
  organisationId: string,
  billing: boolean,
): Promise<NeedsStep> {
  const [offices, clients, contracts] = await Promise.all([
    supabase
      .from("sites")
      .select("id, kind, name, address, geofence_set_at")
      .eq("organisation_id", organisationId)
      .eq("kind", "office")
      .eq("status", "active")
      .order("created_at", { ascending: true })
      .limit(5),
    billing
      ? supabase
          .from("clients")
          .select("id")
          .eq("organisation_id", organisationId)
          .eq("status", "active")
          .order("created_at", { ascending: true })
          .limit(1)
      : null,
    billing
      ? supabase
          .from("contracts")
          .select("id, client_id, status")
          .eq("organisation_id", organisationId)
          .neq("status", "ended")
          .order("created_at", { ascending: true })
          .limit(20)
      : null,
  ]);
  for (const r of [offices, clients, contracts]) {
    if (r?.error) throw new Error(`Could not read what comes before the roster (${r.error.code})`);
  }
  const office = offices.data?.find(isRealSite) ?? (billing ? undefined : offices.data?.[0]);
  const client = clients?.data?.[0];
  if (!billing || (!client && office)) {
    return {
      kind: "office",
      detail: "Add a post with its days and hours, so the roster has shifts to fill.",
      href: office ? `/app/settings/offices/${office.id}#posts` : "/app/settings/offices/new",
    };
  }
  if (!client) {
    return {
      kind: "contract",
      detail: "Add the client first, then its contract with the people it needs and your rates.",
      href: "/app/clients/new",
    };
  }
  const draft = contracts?.data?.find((c) => c.status === "draft");
  if (draft) {
    const base = `/app/clients/${draft.client_id}/contracts/${draft.id}`;
    const loaded = await loadActivationPlan(supabase, organisationId, draft.id);
    const open = loaded?.plan.checks.filter((c) => !c.ok) ?? [];
    for (const code of NEEDS_ORDER) {
      const check = open.find((c) => c.code === code);
      const fix = check && activationFixLink(code, draft.client_id, draft.id);
      if (fix) {
        return {
          kind: "contract",
          detail: `Left on your contract: ${check.messages[0] ?? check.label}`,
          href: fix.href,
        };
      }
    }
    return {
      kind: "contract",
      detail: "Your contract is ready. Activate it to make its posts and shifts.",
      href: `${base}/activate`,
    };
  }
  const live = contracts?.data?.[0];
  if (live) {
    return {
      kind: "contract",
      detail: "Your contract has no open posts. Add one with its days and hours.",
      href: `/app/clients/${live.client_id}/contracts/${live.id}?tab=posts`,
    };
  }
  return {
    kind: "contract",
    detail: "Add a contract with the people it needs, their days and hours, and your rates.",
    href: `/app/clients/${client.id}/contracts/new`,
  };
}

/** Whether the company has each thing (1 or 0, never a full count), for the items in `keys` only. */
export async function loadChecklistFacts(
  supabase: Client,
  organisationId: string,
  keys: readonly ChecklistKey[],
  /** Slice 12.0: false when the company has Clients and billing off (no contract step then). */
  billing = true,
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
  if (want("clock_in", "app")) {
    reads.push(
      (async () => {
        facts.punches = await exists(
          supabase.from("punches").select("id").eq("organisation_id", organisationId).limit(1),
          "clock-ins",
        );
        // Once clock-ins arrive the step is done, whoever is left to invite.
        if (want("app") && facts.punches === 0) {
          facts.notInvited = await countNotInvited(supabase, organisationId);
        }
      })(),
    );
  }
  if (want("needs")) {
    reads.push(
      (async () => {
        facts.posts = await exists(
          supabase
            .from("posts")
            .select("id")
            .eq("organisation_id", organisationId)
            .eq("status", "open")
            .limit(1),
          "posts",
        );
        if (facts.posts === 0) facts.needs = await loadNeedsStep(supabase, organisationId, billing);
      })(),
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
  const facts = await loadChecklistFacts(ctx.supabase, ctx.organisationId, keys, billing);
  const offByCompany = {
    billing: companyOffBy(ctx.access, "invoices") === "company",
    projects: companyOffBy(ctx.access, "projects") === "company",
  };
  return {
    kind: "ok",
    answers,
    input: {
      answers,
      modules: ctx.modules,
      facts,
      billing,
      offByCompany,
      ...(ctx.words
        ? {
            say: sayWith(ctx.words),
            ownWords: ctx.words.place !== null || ctx.words.people !== null,
          }
        : {}),
      canOpen,
    },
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
