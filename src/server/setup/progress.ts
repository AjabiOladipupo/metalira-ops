import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { DEFAULT_WORDS, sayWith, type CompanyWords } from "@/lib/words";
import { actsAsOwner, billingOff, canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import type { AppMode } from "@/lib/app-mode";
import type { Modules } from "@/lib/modules";
import { canAccessHref } from "@/lib/nav";
import { invoicesFromMetalira } from "@/lib/setup/answers";
import { checklistItems } from "@/lib/setup/checklist";
import { PAYROLL_CHECKLIST_ROLES } from "@/lib/setup/later-checklists";
import {
  NOTE_NO_CLIENT,
  NOTE_NO_PEOPLE,
  NOTE_NOT_YET,
  NOTE_UNAVAILABLE,
  assembleProgress,
  companyFacts,
  idleSection,
  progressLink,
  sectionFromItems,
  type ProgressSection,
  type SetupProgress,
} from "@/lib/setup/progress";
import type { Database } from "@/types/db";

import { readSetupChecklist } from "./checklist";
import { readBillChecklist, readPayrollChecklist } from "./later-checklists";

/**
 * Where the company stands on the checklists Home shows (slice 11.9, docs/PHASE_11.md "11.9"), for
 * Lira's `setup.progress`. It calls the same loaders as Home's three cards (`readSetupChecklist`,
 * `readBillChecklist`, `readPayrollChecklist`), as the signed-in person under their own RLS and
 * never the secret key, so a role, hidden area or switched-off part that leaves a card off Home
 * leaves it out here too: a person who can't see a card gets nothing about it. A checklist the
 * person hid from Home still counts (they asked). A part that can't be read is "unavailable",
 * never a guess, and never fails the others. The pure shaping is src/lib/setup/progress.ts.
 */

type Client = SupabaseClient<Database>;

export interface ProgressContext {
  supabase: Client;
  organisationId: string;
  userId: string;
  access: Access;
  modules: Modules;
  appMode: AppMode;
  /** The company's own words (slice 12.5); left out, the app's. */
  words?: CompanyWords;
}

/** The company's pay cycle, as the payroll card reads it; null when it can't be read. */
async function readPayCycle(
  supabase: Client,
  organisationId: string,
): Promise<{ payCycleStartDay: number; payDay: number } | null> {
  const { data, error } = await supabase
    .from("organisations")
    .select("pay_cycle_start_day, pay_day")
    .eq("id", organisationId)
    .maybeSingle();
  if (error || !data) return null;
  return { payCycleStartDay: data.pay_cycle_start_day, payDay: data.pay_day };
}

/** Logs the part and the error's name only (the error may carry data), and says it's unavailable. */
function unavailable(checklist: ProgressSection["checklist"], e: unknown): ProgressSection {
  console.error(
    `setup.progress_read_failed: ${checklist} ${e instanceof Error ? e.name : "unknown"}`,
  );
  return idleSection(checklist, "unavailable", NOTE_UNAVAILABLE);
}

export async function loadSetupProgress(ctx: ProgressContext): Promise<SetupProgress> {
  const { supabase, organisationId, userId, access, modules, appMode } = ctx;
  const canOpen = (href: string) => canAccessHref(access, href, modules);
  const canSwitch = actsAsOwner(access);
  let company: SetupProgress["company"] = null;

  const setup = async (): Promise<ProgressSection | null> => {
    try {
      const read = await readSetupChecklist({
        supabase,
        organisationId,
        userId,
        access,
        modules,
        ignoreDismissed: true,
        words: ctx.words,
      });
      if (read.kind !== "ok") return null;
      // The first-day answers are Settings' own facts: only a role that shows Settings gets them.
      company = canSeeArea(access, "settings")
        ? companyFacts(
            {
              ...read.answers,
              sendsInvoices: invoicesFromMetalira(read.answers, !billingOff(access)),
            },
            modules,
          )
        : null;
      return sectionFromItems("setup", checklistItems(read.input), appMode, canSwitch);
    } catch (e) {
      return unavailable("setup", e);
    }
  };

  const bill = async (): Promise<ProgressSection | null> => {
    try {
      const read = await readBillChecklist({
        supabase,
        organisationId,
        userId,
        access,
        modules,
        appMode,
        ignoreDismissed: true,
      });
      switch (read.kind) {
        case "items":
          return sectionFromItems("bill", read.items, appMode, canSwitch);
        case "complete":
          return idleSection("bill", "complete", "An invoice has been posted.");
        case "no_client": {
          const link = canOpen("/app/clients/new")
            ? progressLink("Add your first client", "/app/clients/new", appMode)
            : null;
          return idleSection(
            "bill",
            "not_started",
            NOTE_NO_CLIENT,
            link
              ? {
                  title: "Add your first client",
                  detail: sayWith(ctx.words ?? DEFAULT_WORDS)(
                    "The company you send {staff} to or invoice.",
                  ),
                  done: false,
                  link,
                }
              : null,
          );
        }
        default:
          return null;
      }
    } catch (e) {
      return unavailable("bill", e);
    }
  };

  const payroll = async (): Promise<ProgressSection | null> => {
    try {
      // Cheap first: nothing is read for a person Payroll isn't for.
      if (!modules.payroll || !hasAnyPack(access, PAYROLL_CHECKLIST_ROLES)) return null;
      const cycle = await readPayCycle(supabase, organisationId);
      if (!cycle) return unavailable("payroll", new Error("pay cycle"));
      const read = await readPayrollChecklist({
        supabase,
        organisationId,
        userId,
        access,
        modules,
        appMode,
        ...cycle,
        ignoreDismissed: true,
      });
      switch (read.kind) {
        case "items":
          return sectionFromItems("payroll", read.items, appMode, canSwitch);
        case "complete":
          return idleSection("payroll", "complete", "A regular payroll run has been released.");
        case "no_people":
          return idleSection("payroll", "not_started", NOTE_NO_PEOPLE);
        case "not_yet":
          return idleSection("payroll", "not_started", NOTE_NOT_YET);
        default:
          return null;
      }
    } catch (e) {
      return unavailable("payroll", e);
    }
  };

  const [a, b, c] = await Promise.all([setup(), bill(), payroll()]);
  const sections = [a, b, c].filter((s): s is ProgressSection => s !== null);
  return assembleProgress({ company, mode: appMode, sections });
}
