import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { canSeeAreas, hasAnyPack, type Access } from "@/lib/access";
import type { AppMode } from "@/lib/app-mode";
import { addDays } from "@/lib/dates";
import { PAYROLL_DUE_WINDOW_DAYS } from "@/lib/home/today";
import type { Modules } from "@/lib/modules";
import { canAccessHref } from "@/lib/nav";
import { invoicesFromMetalira } from "@/lib/setup/answers";
import {
  BILL_CHECKLIST_ROLES,
  PAYROLL_CHECKLIST_ROLES,
  assembleChecklist,
  billChecklistApplies,
  billChecklistItems,
  payrollChecklistApplies,
  payrollChecklistItems,
  type BillFacts,
  type CardChecklist,
  type CardItem,
  type PayrollFacts,
} from "@/lib/setup/later-checklists";
import { payrollTeam } from "@/lib/setup/readiness";
import { organisationToday } from "@/server/business/contracts-data";
import { loadHolidaysBefore, loadNextPayPeriod } from "@/server/payroll/next-pay-day";
import type { Database } from "@/types/db";

import { hasDismissed, loadSetupAnswers } from "./checklist";
import {
  loadBankChangesOnTheWay,
  loadBankFacts,
  loadInvoiceBlockers,
  loadInvoiceState,
  loadPayrollMembers,
  loadPayrollPeople,
  loadPayrollPeopleCheap,
  loadPayrollState,
  loadVatAndNumbering,
} from "./readiness";

/**
 * Home's "Get ready to bill" and "Get ready for payroll" (slice 11.7, docs/PHASE_11.md "11.7"):
 * the loaders. Each reads as the signed-in person under their own RLS (never the secret key),
 * checks the cheap conditions first (role, first-day answers, hidden, one-row facts) so a company
 * that doesn't need a card never pays for its larger reads, and then asks only for the steps the
 * person's role can open. The two heaviest reads (the payroll readiness check and the unbilled
 * queue) are shared with Home's "Needs you today" for the request, and the payroll one runs only
 * once the pay day is near. Counts, one-or-zero facts and, for the payroll roles, names: no pay
 * figure, bank account or personal number. A read that fails throws, and the caller shows nothing.
 */

type Client = SupabaseClient<Database>;

export interface LaterChecklistContext {
  supabase: Client;
  organisationId: string;
  userId: string;
  access: Access;
  modules: Modules;
  appMode: AppMode;
  payCycleStartDay: number;
  payDay: number;
  /**
   * Lira's `setup.progress` (slice 11.9) answers a person who asked, so a checklist they hid from
   * Home still counts; the Home cards leave this off.
   */
  ignoreDismissed?: boolean;
}

/** What the bill checklist's reads found, before it is assembled. */
export type BillRead =
  /** Not a role that sets billing up, or Clients or Invoices is hidden for it. */
  | { kind: "not_for_role" }
  /** The company never answered the first-day questions, or doesn't send invoices from Metalira. */
  | { kind: "off" }
  /** The person hid it from Home. */
  | { kind: "hidden" }
  /** Nothing to bill yet: the company has no client. */
  | { kind: "no_client" }
  /** An invoice has been posted: the checklist's work is done. */
  | { kind: "complete" }
  | { kind: "items"; items: CardItem[] };

/** What the payroll checklist's reads found, before it is assembled. */
export type PayrollRead =
  /** Not a role that prepares payroll, or Payroll or People is hidden for it. */
  | { kind: "not_for_role" }
  /** Payroll is switched off for the company. */
  | { kind: "off" }
  /** The company never answered the first-day questions. */
  | { kind: "no_answers" }
  /** The person hid it from Home. */
  | { kind: "hidden" }
  /** Nobody to pay yet. */
  | { kind: "no_people" }
  /** A regular run has been released: the checklist's work is done. */
  | { kind: "complete" }
  /** People exist but nobody has a pay rate and the pay day is not near. */
  | { kind: "not_yet" }
  | { kind: "items"; items: CardItem[] };

/**
 * Reads what the bill checklist needs, cheap conditions first (role, areas, answers, hidden,
 * one-row facts) so a company that doesn't need it never pays for its larger reads. Throws when a
 * required read fails.
 */
export async function readBillChecklist(
  ctx: Omit<LaterChecklistContext, "payCycleStartDay" | "payDay">,
): Promise<BillRead> {
  const { supabase, organisationId: org, access } = ctx;
  if (!hasAnyPack(access, BILL_CHECKLIST_ROLES)) return { kind: "not_for_role" };
  // A hidden part reads as "nothing there": never tick or untick from rows the role can't read.
  if (!canSeeAreas(access, ["clients", "invoices"])) return { kind: "not_for_role" };
  const answers = await loadSetupAnswers(supabase, org);
  if (!answers || !invoicesFromMetalira(answers, true)) return { kind: "off" };
  if (!ctx.ignoreDismissed && (await hasDismissed(supabase, org, ctx.userId, "bill"))) {
    return { kind: "hidden" };
  }

  const state = await loadInvoiceState(supabase, org);
  if (state.invoicePosted) return { kind: "complete" };
  if (!billChecklistApplies(answers, state)) return { kind: "no_client" };

  const canOpen = (href: string) => canAccessHref(access, href, ctx.modules);
  const facts: BillFacts = {
    ...state,
    vat: null,
    nextInvoiceNumber: null,
    bank: null,
    blockers: null,
  };
  const reads: Promise<void>[] = [];
  if (canOpen("/app/settings/billing")) {
    reads.push(
      loadVatAndNumbering(supabase, org).then((v) => {
        facts.vat = v.vat;
        facts.nextInvoiceNumber = v.nextInvoiceNumber;
      }),
    );
  }
  if (canOpen("/app/settings/bank-account")) {
    reads.push(
      loadBankFacts(supabase, org).then((b) => {
        facts.bank = b;
      }),
    );
  }
  // What holds the next invoice back is a hint, not a tick: a failed read drops the hint and
  // leaves the steps as they are (logged by key only).
  if (!state.invoiceDrafted && canOpen("/app/unbilled")) {
    reads.push(
      loadInvoiceBlockers(supabase, org, ctx.userId)
        .then((b) => {
          facts.blockers = b;
        })
        .catch((e: unknown) => {
          console.error(`setup.bill_blockers_failed: ${e instanceof Error ? e.name : "unknown"}`);
        }),
    );
  }
  await Promise.all(reads);
  const items = billChecklistItems({ answers, facts, appMode: ctx.appMode, canOpen });
  return items ? { kind: "items", items } : { kind: "no_client" };
}

/**
 * The bill checklist, or null: not a role that sets billing up, a hidden Clients or Invoices part,
 * a company that never answered the first-day questions or doesn't send invoices from Metalira,
 * hidden by the person, no client yet, an invoice already posted, or every step done.
 */
export async function loadBillChecklist(ctx: LaterChecklistContext): Promise<CardChecklist | null> {
  const read = await readBillChecklist(ctx);
  return read.kind === "items" ? assembleChecklist(read.items) : null;
}

/**
 * Reads what the payroll checklist needs, cheap conditions first. The full payroll readiness read
 * (every worker's pay inputs) runs only once the pay day is inside Home's own window, where
 * "Payroll due" reads it too and the two share one result for the request; before that, cheap
 * counts answer (review M1, docs/PHASE_11.md "11.7 security review"). Throws when a required read
 * fails.
 */
export async function readPayrollChecklist(ctx: LaterChecklistContext): Promise<PayrollRead> {
  const { supabase, organisationId: org, access, modules } = ctx;
  if (!modules.payroll) return { kind: "off" };
  if (!hasAnyPack(access, PAYROLL_CHECKLIST_ROLES)) return { kind: "not_for_role" };
  if (!canSeeAreas(access, ["payroll", "people"])) return { kind: "not_for_role" };
  const answers = await loadSetupAnswers(supabase, org);
  if (!answers) return { kind: "no_answers" };
  if (!ctx.ignoreDismissed && (await hasDismissed(supabase, org, ctx.userId, "payroll"))) {
    return { kind: "hidden" };
  }

  const [today, state] = await Promise.all([
    organisationToday(supabase, org),
    loadPayrollState(supabase, org),
  ]);
  if (!state.workers) return { kind: "no_people" };
  if (state.runReleased) return { kind: "complete" };
  // The coming run's own pay date when it is already prepared (review M3).
  const period = await loadNextPayPeriod(supabase, org, today, ctx.payCycleStartDay, ctx.payDay);
  const pre = {
    workers: state.workers,
    anyPayRate: state.anyPayRate,
    runReleased: state.runReleased,
    today,
    nextPayDate: period.payDate,
  };
  if (!payrollChecklistApplies(answers, modules, pre)) return { kind: "not_yet" };

  // Names only for a person who can open People, where the same names are on screen; the check
  // itself runs under their RLS. Counts always.
  const canOpen = (href: string) => canAccessHref(access, href, modules);
  const showNames = canOpen("/app/people");
  const near = period.payDate <= addDays(today, PAYROLL_DUE_WINDOW_DAYS);
  const [people, members] = await Promise.all([
    near
      ? loadPayrollPeople(supabase, org, ctx.userId, period.start, showNames)
      : loadPayrollPeopleCheap(supabase, org, { start: period.start, end: period.end }, showNames),
    loadPayrollMembers(supabase, org),
  ]);
  // Details entered but not in force yet. A hint, not a tick: a failed read drops it (logged by name).
  const [bankChanges, payHolidays] =
    people.missingBankDetails.count > 0
      ? await Promise.all([
          loadBankChangesOnTheWay(supabase, org, period).catch((e: unknown) => {
            console.error(`setup.bank_changes_failed: ${e instanceof Error ? e.name : "unknown"}`);
            return null;
          }),
          loadHolidaysBefore(supabase, org, period.payDate),
        ])
      : [null, []];
  const facts: PayrollFacts = {
    workers: state.workers,
    anyPayRate: state.anyPayRate,
    runReleased: state.runReleased,
    runPrepared: state.runPrepared,
    today,
    nextPayDate: period.payDate,
    payHolidays,
    payCycleStartDay: ctx.payCycleStartDay,
    payDay: ctx.payDay,
    people: { ...people, ...(bankChanges ? { bankChanges } : {}) },
    team: payrollTeam(members),
  };
  const items = payrollChecklistItems({ answers, modules, facts, canOpen });
  return items ? { kind: "items", items } : { kind: "not_yet" };
}

/**
 * The payroll checklist, or null: not a role that prepares payroll, Payroll or People hidden,
 * Payroll off, a company that never answered the first-day questions, hidden by the person, nobody
 * to pay, a regular run already released, neither pay set nor a pay day near, or every step done.
 */
export async function loadPayrollChecklist(
  ctx: LaterChecklistContext,
): Promise<CardChecklist | null> {
  const read = await readPayrollChecklist(ctx);
  return read.kind === "items" ? assembleChecklist(read.items) : null;
}
