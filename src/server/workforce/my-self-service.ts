import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { MANAGER_ROLES } from "@/lib/roles";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { cancelOwnLeaveSchema, requestLeaveSchema } from "@/server/people/leave-request-schemas";
import {
  runCancelOwnLeave,
  runRequestLeave,
  type RequestLeaveResult,
} from "@/server/people/leave-requests";
import { payslipDownloadLink, type PayslipLink } from "@/server/payroll/payslip-documents";
import { loadMyPayslips } from "@/server/payroll/payslip-reads";
import { payslipIdSchema } from "@/server/payroll/payslips";
import type { Database } from "@/types/db";

import { consentKindSchema, runWithdrawConsent } from "./consents";
import { requireLinked } from "./my-time";
import { disputeLineSchema, runDisputeLine } from "./timesheet-approval";
import { loadMyHours, type MyHours } from "./timesheet-review-data";

/**
 * A linked manager's own self-service (slice MC.2, owner 5 Dec 2026): from the manager app's "Me"
 * group, the worker app's own-record actions for the employee record the login is linked to (an
 * accepted clock-in link, slice MC.1). Each spec checks the link first (`requireLinked`, read from
 * the caller's own membership, never from input), then runs the worker app's own server code with
 * the manager's own client; the database decides whose record it is
 * (supabase/migrations/20261206121000_manager_self_service.sql).
 *
 * No area (CR.4 default 5: the worker app is unaffected by areas): a custom role that hides parts
 * of the app never hides a person's own days, leave, pay or notices. No module either, except the
 * dispute (Shifts, as My hours): the worker app shows leave and payslips whatever the switches say.
 *
 * What stays refused, in the database: deciding, approving or correcting one's own day or leave
 * (MLTA1, MLTS1, MLLQ6), cancelling one's own approved leave (MLLQ4, HR does), and anything for a
 * login whose link waits or was unlinked. Audit rows come from the tables' row triggers, as for the
 * worker app (the payslip download writes its own `payroll.payslip_downloaded` row).
 */

type Client = SupabaseClient<Database>;

const DAY = "That day wasn't found. Reload the page.";
const REQUEST = "That request wasn't found. Reload the page.";

/**
 * Security review L2: the row must be the linked record's own, in the active company, before the
 * database is asked to act on it. Read under the caller's own RLS; a row of another record, of
 * another company or not readable answers "not found", as the database would.
 */
async function requireOwnRow(
  supabase: Client,
  table: "timesheet_lines" | "leave_requests",
  organisationId: string,
  id: string,
  workerId: string,
  notFound: string,
): Promise<void> {
  const { data, error } = await supabase
    .from(table)
    .select("worker_id")
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`Could not read the row (${error.code})`);
  if (!data || data.worker_id !== workerId) throw new MutationError("invalid", notFound);
}

/** "This is wrong" under one of the linked record's own days on My hours. */
export const disputeMyDaySpec: MutationSpec<typeof disputeLineSchema, { lineId: string }> = {
  schema: disputeLineSchema,
  roles: MANAGER_ROLES,
  module: "shifts",
  area: null,
  run: async ({ supabase, organisationId, userId, data }) => {
    const workerId = await requireLinked({ supabase, organisationId, userId });
    await requireOwnRow(supabase, "timesheet_lines", organisationId, data.lineId, workerId, DAY);
    return runDisputeLine({ supabase }, data);
  },
};

/** "Send request" on My leave, for the linked record. Step 1 goes to its line manager. */
export const requestMyLeaveSpec: MutationSpec<
  typeof requestLeaveSchema,
  RequestLeaveResult & { organisationId: string }
> = {
  schema: requestLeaveSchema,
  roles: MANAGER_ROLES,
  area: null,
  run: async ({ supabase, organisationId, userId, data }) => {
    await requireLinked({ supabase, organisationId, userId });
    return { ...(await runRequestLeave({ supabase, organisationId }, data)), organisationId };
  },
};

/** "Cancel request" on the linked record's own request while it waits for a decision. */
export const cancelMyLeaveSpec: MutationSpec<typeof cancelOwnLeaveSchema, void> = {
  schema: cancelOwnLeaveSchema,
  roles: MANAGER_ROLES,
  area: null,
  run: async ({ supabase, organisationId, userId, data }) => {
    const workerId = await requireLinked({ supabase, organisationId, userId });
    await requireOwnRow(
      supabase,
      "leave_requests",
      organisationId,
      data.requestId,
      workerId,
      REQUEST,
    );
    await runCancelOwnLeave({ supabase, organisationId }, data);
  },
};

/** "Withdraw my reading" on the location or selfie notice (security review L3: those two only). */
export const withdrawMyNoticeSpec: MutationSpec<typeof consentKindSchema, void> = {
  schema: consentKindSchema,
  roles: MANAGER_ROLES,
  area: null,
  run: async ({ supabase, organisationId, userId, data }) => {
    await requireLinked({ supabase, organisationId, userId });
    await runWithdrawConsent({ supabase, organisationId }, data);
  },
};

/**
 * "Download PDF" on My pay: a 60-second link to one of the linked record's own released payslips.
 * The payslip must be in the caller's own list (my_payslips) first, so a payroll reader (owner, HR,
 * Finance) never opens someone else's payslip through their own Pay page.
 */
export const downloadMyOwnPayslipSpec: MutationSpec<typeof payslipIdSchema, PayslipLink> = {
  schema: payslipIdSchema,
  roles: MANAGER_ROLES,
  area: null,
  run: async ({ supabase, organisationId, userId, data }) => {
    await requireLinked({ supabase, organisationId, userId });
    const mine = await loadMyPayslips(supabase, organisationId);
    if (!mine.some((p) => p.payslipId === data.payslipId))
      return { ok: false, reason: "not_found" };
    return payslipDownloadLink(supabase, organisationId, data.payslipId);
  },
};

/**
 * My hours: the linked record's days in the pay period holding `date`, refreshed first for that
 * record only (`workerId` comes from the page's own link check, never from input).
 */
export function loadMyLinkedHours(
  supabase: Client,
  organisationId: string,
  workerId: string,
  date?: string,
): Promise<MyHours> {
  return loadMyHours(supabase, organisationId, date, [workerId]);
}
