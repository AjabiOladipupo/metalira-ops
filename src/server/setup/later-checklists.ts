import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { canSeeAreas, hasAnyPack, type Access } from "@/lib/access";
import type { AppMode } from "@/lib/app-mode";
import { addDays } from "@/lib/dates";
import { PAYROLL_DUE_WINDOW_DAYS, nextPayPeriod } from "@/lib/home/today";
import type { Modules } from "@/lib/modules";
import { canAccessHref } from "@/lib/nav";
import {
  BILL_CHECKLIST_ROLES,
  PAYROLL_CHECKLIST_ROLES,
  billChecklistApplies,
  buildBillChecklist,
  buildPayrollChecklist,
  payrollChecklistApplies,
  type BillFacts,
  type CardChecklist,
  type PayrollFacts,
} from "@/lib/setup/later-checklists";
import { hasSecondApprover } from "@/lib/setup/readiness";
import { organisationToday } from "@/server/business/contracts-data";
import type { Database } from "@/types/db";

import { hasDismissed, loadSetupAnswers } from "./checklist";
import {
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
}

/**
 * The bill checklist, or null: not a role that sets billing up, a hidden Clients or Invoices part,
 * a company that never answered the first-day questions or doesn't send invoices from Metalira,
 * hidden by the person, no client yet, an invoice already posted, or every step done.
 */
export async function loadBillChecklist(ctx: LaterChecklistContext): Promise<CardChecklist | null> {
  const { supabase, organisationId: org, access } = ctx;
  if (!hasAnyPack(access, BILL_CHECKLIST_ROLES)) return null;
  // A hidden part reads as "nothing there": never tick or untick from rows the role can't read.
  if (!canSeeAreas(access, ["clients", "invoices"])) return null;
  const answers = await loadSetupAnswers(supabase, org);
  if (!answers?.sendsInvoices) return null;
  if (await hasDismissed(supabase, org, ctx.userId, "bill")) return null;

  const state = await loadInvoiceState(supabase, org);
  if (!billChecklistApplies(answers, state)) return null;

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
  return buildBillChecklist({ answers, facts, appMode: ctx.appMode, canOpen });
}

/**
 * The payroll checklist, or null: not a role that prepares payroll, Payroll or People hidden,
 * Payroll off, a company that never answered the first-day questions, hidden by the person, nobody
 * to pay, a regular run already released, neither pay set nor a pay day near, or every step done.
 */
export async function loadPayrollChecklist(
  ctx: LaterChecklistContext,
): Promise<CardChecklist | null> {
  const { supabase, organisationId: org, access, modules } = ctx;
  if (!modules.payroll) return null;
  if (!hasAnyPack(access, PAYROLL_CHECKLIST_ROLES)) return null;
  if (!canSeeAreas(access, ["payroll", "people"])) return null;
  const answers = await loadSetupAnswers(supabase, org);
  if (!answers) return null;
  if (await hasDismissed(supabase, org, ctx.userId, "payroll")) return null;

  const [today, state] = await Promise.all([
    organisationToday(supabase, org),
    loadPayrollState(supabase, org),
  ]);
  const period = nextPayPeriod(today, ctx.payCycleStartDay, ctx.payDay);
  const pre = {
    workers: state.workers,
    anyPayRate: state.anyPayRate,
    runReleased: state.runReleased,
    today,
    nextPayDate: period.payDate,
  };
  if (!payrollChecklistApplies(answers, modules, pre)) return null;

  // Names only for a person who can open People, where the same names are on screen; the check
  // itself runs under their RLS. Counts always. The full payroll readiness read (every worker's
  // pay inputs) runs only once the pay day is inside Home's own window, where "Payroll due" reads
  // it too and the two share one result for the request; before that, cheap counts answer (review
  // M1, docs/PHASE_11.md "11.7 security review").
  const canOpen = (href: string) => canAccessHref(access, href, modules);
  const showNames = canOpen("/app/people");
  const near = period.payDate <= addDays(today, PAYROLL_DUE_WINDOW_DAYS);
  const [people, members] = await Promise.all([
    near
      ? loadPayrollPeople(supabase, org, ctx.userId, period.start, showNames)
      : loadPayrollPeopleCheap(supabase, org, { start: period.start, end: period.end }, showNames),
    loadPayrollMembers(supabase, org),
  ]);
  const facts: PayrollFacts = {
    workers: state.workers,
    anyPayRate: state.anyPayRate,
    runReleased: state.runReleased,
    runPrepared: state.runPrepared,
    today,
    nextPayDate: period.payDate,
    payCycleStartDay: ctx.payCycleStartDay,
    payDay: ctx.payDay,
    people,
    secondApprover: hasSecondApprover(members),
  };
  return buildPayrollChecklist({ answers, modules, facts, canOpen });
}
