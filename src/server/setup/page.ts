import "server-only";

import { cache } from "react";

import { hasAnyPack } from "@/lib/access";
import type { Checklist } from "@/lib/setup/checklist";
import {
  BILL_CHECKLIST_ROLES,
  PAYROLL_CHECKLIST_ROLES,
  type CardChecklist,
} from "@/lib/setup/later-checklists";
import type { ManagerRole } from "@/lib/roles";
import { createServerSupabase } from "@/lib/supabase/server";
import { getActiveCompany } from "@/server/identity/company-data";
import { pageWords } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";

import { SETUP_CHECKLIST_ROLES, loadSetupChecklist } from "./checklist";
import {
  loadBillChecklist,
  loadPayrollChecklist,
  type LaterChecklistContext,
} from "./later-checklists";

/**
 * Render only (slice 11.5): reads the page session, so Server Actions and Route Handlers never
 * import it (tests/unit/identity/page-session-boundary.test.ts).
 *
 * The signed-in manager's setup checklist for this request (React cache), or null when there is
 * none to show. Never throws: a read that fails is logged and Home shows nothing in its place,
 * never an error and never a wait.
 */
export const getSetupChecklist = cache(async (): Promise<Checklist | null> => {
  try {
    const [session, company] = await Promise.all([getPageSession(), getActiveCompany()]);
    const active = session?.active;
    if (!session || !active || !company) return null;
    if (!hasAnyPack(active.access, SETUP_CHECKLIST_ROLES)) return null;
    const supabase = await createServerSupabase();
    return await loadSetupChecklist({
      supabase,
      organisationId: active.organisationId,
      userId: session.user.id,
      access: active.access,
      modules: company.modules,
      words: await pageWords(),
    });
  } catch (e) {
    console.error(`setup.checklist_read_failed: ${e instanceof Error ? e.name : "unknown"}`);
    return null;
  }
});

/** The context the later checklists read with, or null when signed out or managing no company. */
async function laterContext(roles: readonly ManagerRole[]): Promise<LaterChecklistContext | null> {
  const [session, company] = await Promise.all([getPageSession(), getActiveCompany()]);
  const active = session?.active;
  if (!session || !active || !company) return null;
  if (!hasAnyPack(active.access, roles)) return null;
  return {
    supabase: await createServerSupabase(),
    organisationId: active.organisationId,
    userId: session.user.id,
    access: active.access,
    modules: company.modules,
    appMode: company.appMode,
    payCycleStartDay: company.payCycleStartDay,
    payDay: company.payDay,
  };
}

/**
 * "Get ready to bill" for this request (slice 11.7), or null. Never throws: a read that fails is
 * logged by its key and Home shows nothing in its place.
 */
export const getBillChecklist = cache(async (): Promise<CardChecklist | null> => {
  try {
    const ctx = await laterContext(BILL_CHECKLIST_ROLES);
    return ctx ? await loadBillChecklist(ctx) : null;
  } catch (e) {
    console.error(`setup.bill_checklist_read_failed: ${e instanceof Error ? e.name : "unknown"}`);
    return null;
  }
});

/** "Get ready for payroll" for this request (slice 11.7), or null. Never throws. */
export const getPayrollChecklist = cache(async (): Promise<CardChecklist | null> => {
  try {
    const ctx = await laterContext(PAYROLL_CHECKLIST_ROLES);
    return ctx ? await loadPayrollChecklist(ctx) : null;
  } catch (e) {
    console.error(
      `setup.payroll_checklist_read_failed: ${e instanceof Error ? e.name : "unknown"}`,
    );
    return null;
  }
});
