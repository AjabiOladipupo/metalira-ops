/**
 * Slice AP.5: the support desk's pure parts (isomorphic: pages, server actions, unit tests). The
 * database decides and checks again (migration 20261214090000_admin_support_desk); the field lists
 * below are the exact keys its lookup returns, pinned by tests/rls/admin-support.test.ts, so no
 * other field (pay, bank, ID numbers, phone, selfies, locations, documents) can slip in.
 */

/** Lookups an admin may make in an hour (MLPX4). */
export const SUPPORT_LOOKUPS_PER_HOUR = 60;
/** Fixes an admin may make in an hour, all kinds together (MLPXA). */
export const SUPPORT_FIXES_PER_HOUR = 30;
/** Password links one login may be sent from the support desk in 24 hours (MLPXA). */
export const SUPPORT_RESET_LINKS_PER_DAY = 3;

/** The lookup's top level. */
export const SUPPORT_RESULT_KEYS = [
  "by",
  "email",
  "found",
  "invite",
  "manager",
  "name",
  "refused",
  "worker",
] as const;

/** A manager login in the company. */
export const SUPPORT_MANAGER_KEYS = [
  "areas",
  "custom_role",
  "failed_sign_ins_15m",
  "last_sign_in_at",
  "member_since",
  "roles",
  "sign_in_locked_until",
  "status",
  "user_id",
] as const;

/** A manager invite not yet accepted. */
export const SUPPORT_INVITE_KEYS = [
  "can_resend",
  "custom_role",
  "expired",
  "expires_at",
  "invite_id",
  "role",
  "sent_at",
] as const;

/** A worker record and its app login. */
export const SUPPORT_WORKER_KEYS = [
  "can_resend_invite",
  "failed_pins",
  "invite",
  "last_app_sign_in_at",
  "last_clock_in_at",
  "last_clock_in_site",
  "lockouts_7d",
  "login_user_id",
  "notices",
  "pin_held",
  "pin_locked_until",
  "pin_set",
  "pin_set_at",
  "recent_flags",
  "staff_id",
  "status",
  "worker_id",
] as const;

/** The company problems panel. */
export const SUPPORT_PROBLEM_KEYS = [
  "client_emails_7d",
  "jobs_failed_7d",
  "manager_emails_7d",
  "organisation_name",
  "stuck",
  "team_invites_7d",
] as const;

export const SUPPORT_STUCK_KEYS = [
  "company_bank_accounts",
  "imports",
  "invoice_drafts",
  "payroll_approved",
  "payroll_in_review",
  "staff_id_corrections",
  "worker_bank_changes",
] as const;
export type SupportStuckKey = (typeof SUPPORT_STUCK_KEYS)[number];

/** Plain words for each stuck item, with how long counts as stuck. */
export const SUPPORT_STUCK_LABELS: Record<SupportStuckKey, string> = {
  payroll_in_review: "Payroll runs in review for more than 3 days",
  payroll_approved: "Payroll runs approved but not released for more than 3 days",
  invoice_drafts: "Invoice drafts older than 14 days",
  imports: "Employee files uploaded but not finished for more than a day",
  worker_bank_changes:
    "Worker bank-detail changes waiting for a second approver for more than 3 days",
  company_bank_accounts: "Company bank-account changes waiting for more than 3 days",
  staff_id_corrections: "Staff ID corrections waiting for more than 3 days",
};

/** What the person typed: an email address, a staff ID, or neither (MLPX5). */
export function supportQueryKind(raw: string): "email" | "staff_id" | null {
  const q = raw.trim();
  if (q.includes("@")) {
    return q.length <= 320 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(q) ? "email" : null;
  }
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/.test(q) ? "staff_id" : null;
}

export const MANAGER_STATUS_LABELS: Record<string, string> = {
  signed_up: "Signed up",
  never_signed_in: "Never signed in",
};

export const WORKER_INVITE_STATE_LABELS: Record<string, string> = {
  pending: "Invite waiting",
  expired: "Invite expired",
  used: "PIN set from the invite",
  cancelled: "Invite cancelled",
};

/** Worker notices, by the kind the worker app records (worker_consents.kind). */
export const NOTICE_KIND_LABELS: Record<string, string> = {
  location: "Location notice",
  selfie: "Selfie notice",
  app_notice: "Worker app notice",
  incident_photo: "Incident photo notice",
};

export function noticeKindLabel(kind: string): string {
  return NOTICE_KIND_LABELS[kind] ?? kind;
}

/** Client email kinds and the outcomes the problems panel counts (invoice_sends). */
export const CLIENT_EMAIL_KIND_LABELS: Record<string, string> = {
  invoice: "Invoices",
  credit_note: "Credit notes",
  receipt: "Receipts",
  reminder: "Payment reminders",
};

export const CLIENT_EMAIL_STATUS_LABELS: Record<string, string> = {
  failed: "failed",
  refused_cap: "held back by a limit",
  not_configured: "not sent: email not set up",
};

/** Review L3: what happened to an invite support sent again (src/server/admin/support-notices.ts). */
export type SupportInviteOutcome =
  "sent" | "skipped" | "issue_failed" | "email_failed" | "commit_failed";

/** The line the admin sees for each outcome, for a manager or a worker invite. */
export function supportInviteMessage(
  outcome: SupportInviteOutcome,
  kind: "manager" | "worker",
): { ok: boolean; message: string } {
  const again =
    kind === "worker"
      ? "This worker's resend for today is used: try again tomorrow, or ask HR to send one."
      : "It counts against the company's invites for today; try again later.";
  switch (outcome) {
    case "sent":
      return {
        ok: true,
        message:
          kind === "worker"
            ? "A new worker app invite is emailed. Its link works for 7 days; the old link no longer works."
            : "A new invite link is emailed. It works for 7 days; the old link no longer works.",
      };
    case "skipped":
      return {
        ok: false,
        message: `Email isn't set up here, so nothing was sent. The old link still works. ${again}`,
      };
    case "issue_failed":
      return {
        ok: false,
        message: `The new link couldn't be made, so nothing was sent. The old link still works. ${again}`,
      };
    case "email_failed":
      return {
        ok: false,
        message: `The new link was made but the email didn't go. The old link still works. ${again}`,
      };
    case "commit_failed":
      return {
        ok: false,
        message:
          "The email went, but the invite couldn't take the new link, so that link won't work. The old link still works; ask the company to send a new invite.",
      };
  }
}

/**
 * Review L1: what the password link does besides, said in the confirm. An emailed sign-in link
 * closes the person's solo paths for 14 days from when it is sent.
 */
export const SUPPORT_PASSWORD_LINK_CONFIRM =
  "Email this person a link to choose a new password? It goes to their own address only. Sending it closes their solo paths for 14 days: a sole owner's bank-account change and bank-details check, closing the company and linking their own employee record.";
