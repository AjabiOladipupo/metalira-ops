import { z } from "zod";

import { supportQueryKind } from "@/lib/admin/support";

import { adminReasonSchema } from "./schemas";

/**
 * Slice AP.5: the support desk's form input, parsed at the server boundary, and the shape of what
 * the database returns (only the fields in src/lib/admin/support.ts; anything else fails to parse).
 */

const organisationId = z.uuid("Choose a company");

export const supportFindSchema = z.object({
  organisationId,
  query: z
    .string()
    .trim()
    .min(1, "Type an email address or a staff ID")
    .max(320, "Type an email address or a staff ID")
    .refine((q) => supportQueryKind(q) !== null, "Type an exact email address or staff ID"),
});

export const supportInviteSchema = z.object({
  organisationId,
  inviteId: z.uuid(),
  reason: adminReasonSchema,
});
export const supportWorkerSchema = z.object({
  organisationId,
  workerId: z.uuid(),
  reason: adminReasonSchema,
});
export const supportLoginSchema = z.object({
  organisationId,
  userId: z.uuid(),
  reason: adminReasonSchema,
});

const ts = z.string();
const count = z.number().int();

export const supportManagerSchema = z
  .object({
    user_id: z.uuid(),
    roles: z.array(z.string()),
    custom_role: z.string().nullable(),
    areas: z.array(z.string()).nullable(),
    status: z.enum(["signed_up", "never_signed_in"]),
    member_since: ts,
    last_sign_in_at: ts.nullable(),
    sign_in_locked_until: ts.nullable(),
    failed_sign_ins_15m: count,
  })
  .strict();

export const supportInviteResultSchema = z
  .object({
    invite_id: z.uuid(),
    role: z.string(),
    custom_role: z.string().nullable(),
    sent_at: ts,
    expires_at: ts,
    expired: z.boolean(),
    can_resend: z.boolean(),
  })
  .strict();

export const supportWorkerResultSchema = z
  .object({
    worker_id: z.uuid(),
    staff_id: z.string(),
    status: z.string(),
    login_user_id: z.uuid().nullable(),
    pin_set: z.boolean(),
    pin_set_at: ts.nullable(),
    pin_locked_until: ts.nullable(),
    pin_held: z.boolean(),
    failed_pins: count,
    last_app_sign_in_at: ts.nullable(),
    last_clock_in_at: ts.nullable(),
    last_clock_in_site: z.string().nullable(),
    invite: z
      .object({
        state: z.enum(["pending", "expired", "used", "cancelled"]),
        sent_at: ts,
        expires_at: ts,
      })
      .strict()
      .nullable(),
    can_resend_invite: z.boolean(),
    notices: z.array(
      z
        .object({
          kind: z.string(),
          version: z.string(),
          read_at: ts,
          withdrawn_at: ts.nullable(),
        })
        .strict(),
    ),
    lockouts_7d: count,
    recent_flags: z.array(
      z.object({ at: ts, kind: z.string(), flags: z.array(z.string()) }).strict(),
    ),
  })
  .strict();

export const supportPersonSchema = z
  .object({
    found: z.boolean(),
    by: z.enum(["email", "staff_id"]),
    /** Re-review N-L2: the person is out of the desk's reach (no details come with it). */
    refused: z.enum(["MLPX6", "MLPAC"]).nullable(),
    name: z.string().nullable(),
    email: z.string().nullable(),
    manager: supportManagerSchema.nullable(),
    invite: supportInviteResultSchema.nullable(),
    worker: supportWorkerResultSchema.nullable(),
  })
  .strict();

export type SupportPerson = z.output<typeof supportPersonSchema>;

const stuckItem = z.object({ count, oldest: ts.nullable() }).strict();

export const supportProblemsSchema = z
  .object({
    organisation_name: z.string(),
    client_emails_7d: z.array(z.object({ kind: z.string(), status: z.string(), count }).strict()),
    manager_emails_7d: count,
    team_invites_7d: count,
    jobs_failed_7d: z.array(z.object({ job: z.string(), count }).strict()),
    stuck: z
      .object({
        payroll_in_review: stuckItem,
        payroll_approved: stuckItem,
        invoice_drafts: stuckItem,
        imports: stuckItem,
        worker_bank_changes: stuckItem,
        company_bank_accounts: stuckItem,
        staff_id_corrections: stuckItem,
      })
      .strict(),
  })
  .strict();

export type SupportProblems = z.output<typeof supportProblemsSchema>;

/** What platform_support_invite_issue returns to the server for the email. */
export const supportIssueSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("manager"),
    invite_id: z.uuid(),
    email: z.email(),
    organisation_name: z.string(),
    role: z.string(),
    custom_role: z.string().nullable(),
    inviter_name: z.string().nullable(),
    expires_at: ts,
  }),
  z.object({
    kind: z.literal("worker"),
    invite_id: z.uuid(),
    email: z.email(),
    organisation_name: z.string(),
    company_code: z.string(),
    first_name: z.string(),
    staff_id: z.string(),
    expires_at: ts,
  }),
]);
