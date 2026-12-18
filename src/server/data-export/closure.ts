import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { z } from "zod";

import { CLOSURE_REASONS } from "@/lib/closure-reasons";
import { ACCOUNT_CLOSERS } from "@/lib/data-export";
import { formatDate } from "@/lib/dates";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import {
  CompanyClosureEmail,
  companyClosureSubject,
  type CompanyClosureKind,
} from "@/server/email/templates/company-closure";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

/**
 * Closing the company's account (slice 9.2; slice DR.1, owner, 18 Dec 2026, the lawyer's and
 * accountant's answer: data is kept "12 months" after a company leaves, then deleted).
 *
 * - An owner closes or reopens it on Settings > Data and export, after typing their password
 *   (FP.3's fresh sign-in, checked again in the database) and, to close, typing CLOSE. Never
 *   through Lira (MLDX0). The data is due for deletion 12 calendar months after the closing day
 *   (`RETENTION_MONTHS`; the database checks the same date).
 * - Every owner is emailed when it closes, 14 days and 1 day before the deletion date, and when it
 *   is reopened (the daily job; the closing email is also sent at once).
 * - The deletion: the daily job lists the companies due and what each holds
 *   (`company_deletion_plan`), and deletes nothing unless the server-only flag
 *   `COMPANY_DELETION_ENABLED` is exactly "true". It is off by default; the lawyer and accountant answered
 *   the retention question with 12 months (DR.1, docs/RULES_NIGERIA.md), and the owner sets the
 *   flag once DR.1 is merged. Until then, nothing destructive runs in production.
 * - Closing changes nothing else yet: the app keeps working, so the company can download its
 *   export (read-only mode comes with subscriptions, slice 9.4).
 */

export interface ClosureView {
  id: string;
  closedOn: string;
  deletionDueOn: string;
  closedAt: string;
}

export async function loadClosure(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<ClosureView | null> {
  const { data, error } = await supabase
    .from("company_closures")
    .select("id, closed_on, deletion_due_on, closed_at")
    .eq("organisation_id", organisationId)
    .is("cancelled_at", null)
    .maybeSingle();
  if (error || !data) return null;
  return {
    id: data.id,
    closedOn: data.closed_on,
    deletionDueOn: data.deletion_due_on,
    closedAt: data.closed_at,
  };
}

export const CLOSE_WORD = "CLOSE";

export const closeCompanyInput = z.object({
  confirm: z
    .string()
    .trim()
    .refine((v) => v.toUpperCase() === CLOSE_WORD, `Type ${CLOSE_WORD} to confirm`),
  // Slice AP.2: why the account is closed, counted on the admin portal as a customer lost.
  reason: z.enum(CLOSURE_REASONS, "Choose a reason"),
});

export const reopenCompanyInput = z.object({});

function closureRefusal(code: string | undefined, message: string | undefined): MutationError {
  if (code === "MLCL1" || code === "MLDX0" || code === "42501") {
    return new MutationError("forbidden", message ?? "Only an owner can do this.");
  }
  if (code === "MLCL2") {
    return new MutationError("invalid", "Enter your password again to confirm it's you.", {
      password: "Enter your password",
    });
  }
  if (code === "MLCLB") {
    return new MutationError("invalid", "Choose a reason from the list.", {
      reason: "Choose a reason",
    });
  }
  if (code === "MLCL3" || code === "MLCL4" || code === "MLCL5" || code === "MLCLA") {
    return new MutationError("invalid", message ?? "That can't be done now.");
  }
  return new MutationError("failed", "That wasn't saved.");
}

export const closeCompanySpec: MutationSpec<
  typeof closeCompanyInput,
  { closureId: string; closedOn: string; deletionDueOn: string; reason: string }
> = {
  schema: closeCompanyInput,
  roles: ACCOUNT_CLOSERS,
  area: "settings",
  run: async ({ supabase, organisationId, data: input }) => {
    const { data, error } = await supabase.rpc("close_company", {
      p_organisation_id: organisationId,
      p_reason: input.reason,
    });
    const row = data?.[0];
    if (error || !row) throw closureRefusal(error?.code, error?.message);
    return {
      closureId: row.closure_id,
      closedOn: row.closed_on,
      deletionDueOn: row.deletion_due_on,
      reason: input.reason,
    };
  },
  event: ({ result }) => ({
    action: "company.account_closed",
    entity: "company_closures",
    entityId: result.closureId,
    after: {
      closed_on: result.closedOn,
      deletion_due_on: result.deletionDueOn,
      reason: result.reason,
    },
  }),
};

export const reopenCompanySpec: MutationSpec<typeof reopenCompanyInput, { closureId: string }> = {
  schema: reopenCompanyInput,
  roles: ACCOUNT_CLOSERS,
  area: "settings",
  run: async ({ supabase, organisationId }) => {
    const { data, error } = await supabase.rpc("reopen_company", {
      p_organisation_id: organisationId,
    });
    if (error || !data) throw closureRefusal(error?.code, error?.message);
    return { closureId: data };
  },
  event: ({ result }) => ({
    action: "company.account_reopened",
    entity: "company_closures",
    entityId: result.closureId,
  }),
};

/** The server-only switch for the deletion itself: exactly "true", or nothing is deleted. */
export function companyDeletionEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.COMPANY_DELETION_ENABLED?.trim() === "true";
}

type Admin = SupabaseClient<Database>;

/** Every owner's confirmed email address (at most 10). */
async function ownerAddresses(admin: Admin, organisationId: string): Promise<string[]> {
  const { data, error } = await admin
    .from("memberships")
    .select("user_id")
    .eq("organisation_id", organisationId)
    .overlaps("packs", ["owner"]);
  if (error) throw new Error(`Could not read the owners (${error.code})`);
  const addresses: string[] = [];
  for (const { user_id: userId } of (data ?? []).slice(0, 10)) {
    const { data: user } = await admin.auth.admin.getUserById(userId);
    const to = user.user?.email;
    if (to && user.user?.email_confirmed_at && z.email().safeParse(to).success) {
      if (!addresses.some((a) => a.toLowerCase() === to.toLowerCase())) addresses.push(to);
    }
  }
  return addresses;
}

/**
 * Emails every owner one closure notice, once (claimed first, so two runs never both send).
 * Returns the emails sent. Logs error names only.
 */
export async function emailClosureNotice(
  closureId: string,
  kind: CompanyClosureKind,
  admin: Admin = createAdminSupabase({ channel: "system" }),
): Promise<number> {
  try {
    z.uuid().parse(closureId);
    const { data: closure, error } = await admin
      .from("company_closures")
      .select("id, organisation_id, deletion_due_on")
      .eq("id", closureId)
      .maybeSingle();
    if (error || !closure) return 0;
    const addresses = await ownerAddresses(admin, closure.organisation_id);
    if (addresses.length === 0) return 0;
    const claim = await admin.rpc("claim_company_closure_notice", {
      p_closure_id: closureId,
      p_kind: kind,
    });
    if (claim.error) throw new Error(`Could not claim the notice (${claim.error.code})`);
    if (!claim.data) return 0;
    const { data: org } = await admin
      .from("organisations")
      .select("name")
      .eq("id", closure.organisation_id)
      .maybeSingle();
    const appUrl = emailAppUrl();
    const organisationName = emailDisplayName(org?.name ?? null);
    let sent = 0;
    for (const [i, to] of addresses.entries()) {
      try {
        await sendEmail({
          to,
          subject: companyClosureSubject(kind, organisationName),
          react: createElement(CompanyClosureEmail, {
            kind,
            organisationName,
            deletionDue: formatDate(closure.deletion_due_on),
            dataUrl: `${appUrl}/app/settings/data`,
            appUrl,
          }),
          tags: [{ name: "type", value: `company_closure_${kind}` }],
          idempotencyKey: `company-closure/${closureId}/${kind}/${i}`,
        });
        sent += 1;
      } catch (sendError) {
        console.error(
          "data_export.closure_email_failed:",
          sendError instanceof Error ? sendError.name : "unknown",
        );
      }
    }
    // Review fix L2: if every email failed, the claim is released so the next run tries again.
    if (sent === 0) {
      const released = await admin.rpc("release_company_closure_notice", {
        p_closure_id: closureId,
        p_kind: kind,
      });
      if (released.error) throw new Error(`Could not release the notice (${released.error.code})`);
    }
    return sent;
  } catch (error) {
    console.error(
      "data_export.closure_notice_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return 0;
  }
}

export interface ClosureJobResult {
  notices: number;
  emailed: number;
  /** Companies whose deletion date has come. */
  due: number;
  /** Rows each would lose, summed (the report). */
  dueRows: number;
  deletionEnabled: boolean;
  deleted: number;
  storageCleared: number;
  failed: number;
}

/**
 * The daily job (/api/cron/company-closures). Sends the closure notices due, then reports the
 * companies due for deletion. Deletes only when `companyDeletionEnabled(env)`; otherwise it calls
 * nothing that changes data. Logs counts and error names only.
 */
export async function runCompanyClosureJob(
  options: { env?: NodeJS.ProcessEnv; admin?: Admin } = {},
): Promise<ClosureJobResult> {
  const env = options.env ?? process.env;
  const admin = options.admin ?? createAdminSupabase({ channel: "system" });
  const deletionEnabled = companyDeletionEnabled(env);
  const result: ClosureJobResult = {
    notices: 0,
    emailed: 0,
    due: 0,
    dueRows: 0,
    deletionEnabled,
    deleted: 0,
    storageCleared: 0,
    failed: 0,
  };

  const notices = await admin.rpc("company_closure_notices_due");
  if (notices.error) throw new Error(`Could not list closure notices (${notices.error.code})`);
  for (const n of notices.data ?? []) {
    result.notices += 1;
    result.emailed += await emailClosureNotice(n.closure_id, n.kind as CompanyClosureKind, admin);
  }

  const due = await admin.rpc("company_deletions_due");
  if (due.error) throw new Error(`Could not list deletions due (${due.error.code})`);
  for (const company of due.data ?? []) {
    result.due += 1;
    try {
      const plan = await admin.rpc("company_deletion_plan", {
        p_organisation_id: company.organisation_id,
      });
      if (plan.error) throw new Error(`Could not plan the deletion (${plan.error.code})`);
      result.dueRows += (plan.data ?? []).reduce((sum, t) => sum + Number(t.row_count), 0);
      if (!deletionEnabled) continue;
      const deleted = await admin.rpc("delete_company_data", {
        p_organisation_id: company.organisation_id,
        p_confirm: company.organisation_id,
      });
      if (deleted.error) throw new Error(`The deletion failed (${deleted.error.code})`);
      result.deleted += 1;
    } catch (error) {
      result.failed += 1;
      console.error(
        "data_export.deletion_failed:",
        error instanceof Error ? error.name : "unknown",
      );
    }
  }

  if (deletionEnabled) {
    const toClear = await admin.rpc("company_storage_to_clear");
    if (toClear.error) throw new Error(`Could not list storage to clear (${toClear.error.code})`);
    for (const { organisation_id: organisationId } of toClear.data ?? []) {
      try {
        if (await clearCompanyStorage(admin, organisationId)) result.storageCleared += 1;
      } catch (error) {
        result.failed += 1;
        console.error(
          "data_export.storage_clear_failed:",
          error instanceof Error ? error.name : "unknown",
        );
      }
    }
  }
  return result;
}

/** Removes a deleted company's Storage objects, 100 at a time; true when none are left. */
async function clearCompanyStorage(admin: Admin, organisationId: string): Promise<boolean> {
  for (let round = 0; round < 50; round++) {
    const { data, error } = await admin.rpc("company_storage_objects", {
      p_organisation_id: organisationId,
      p_limit: 1000,
    });
    if (error) throw new Error(`Could not list the files (${error.code})`);
    const objects = data ?? [];
    if (objects.length === 0) {
      const done = await admin.rpc("company_storage_cleared", {
        p_organisation_id: organisationId,
      });
      if (done.error) throw new Error(`Could not mark the files cleared (${done.error.code})`);
      return true;
    }
    const byBucket = new Map<string, string[]>();
    for (const o of objects) byBucket.set(o.bucket, [...(byBucket.get(o.bucket) ?? []), o.name]);
    for (const [bucket, names] of byBucket) {
      for (let i = 0; i < names.length; i += 100) {
        const removed = await admin.storage.from(bucket).remove(names.slice(i, i + 100));
        if (removed.error) throw new Error("Could not remove files");
      }
    }
  }
  return false;
}
