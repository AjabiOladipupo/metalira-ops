/**
 * Slice MC.3 (owner, 5 Dec 2026): a company's only owner links their own manager login to their
 * own employee record in one step, after typing their password (FP.3's fresh sign-in). The
 * database decides (public.sole_owner_clock_link_option and
 * public.link_own_clock_record_sole_owner); this file names its answers and words them.
 */

export const SOLE_OWNER_LINK_STATES = [
  "available",
  "linked",
  "other_owners",
  "no_record",
  "several",
  "ended",
  "pending",
  "has_login",
  "record_new",
  "email_changed",
  "recent_recovery",
  // Review fix L3 (5 Dec 2026): FP.3's other solo closures.
  "approver_left",
  "cancelled_by_link",
  "owner_too_new",
] as const;

export type SoleOwnerLinkState = (typeof SOLE_OWNER_LINK_STATES)[number];

export interface SoleOwnerLinkOption {
  state: SoleOwnerLinkState;
  /** The employee record with the owner's sign-in email, when there is one. */
  workerId: string | null;
  workerName: string | null;
  staffId: string | null;
  /**
   * Review fix, money L2: how many other members hold the HR or super admin pack, who could set
   * the owner's pay and decide their leave once linked. Null when the answer names no record.
   */
  otherDeciders: number | null;
}

/**
 * True when the answer is about the company's only owner and their login isn't linked yet, so the
 * page offers (or explains) the one-step link instead of "ask HR".
 */
export function isSoleOwnerOption(option: SoleOwnerLinkOption): boolean {
  return option.state !== "other_owners" && option.state !== "linked";
}

/** The record as the owner sees it: "Ada Obi (MC-0001)". */
export function soleOwnerRecordLabel(option: SoleOwnerLinkOption): string {
  const name = option.workerName?.trim() || "your employee record";
  return option.staffId ? `${name} (${option.staffId})` : name;
}

/**
 * Why the one-step link isn't open, in a sentence, or null when it is (`available`) or when there
 * is nothing to say (`linked`, `other_owners`: those pages already say how to get linked).
 */
export function soleOwnerLinkBlocker(option: SoleOwnerLinkOption): string | null {
  switch (option.state) {
    case "available":
    case "linked":
    case "other_owners":
      return null;
    case "no_record":
      return "No employee record uses the email you sign in with. Add yourself in People with that email, then come back after 7 days.";
    case "several":
      return "More than one employee record uses the email you sign in with. Change the email on the one that isn't yours.";
    case "ended":
      return "The employee record with your email has ended, so it can't be linked.";
    case "pending":
      return "A link for your login is already waiting. Accept it from My time.";
    case "has_login":
      return "The employee record with your email already has a login of its own.";
    case "record_new":
      return "The employee record with your email is new or its email changed in the last 7 days. Link it after that.";
    case "email_changed":
      return "Your sign-in email changed in the last 7 days. Link your record after that.";
    case "recent_recovery":
      return "Your password was reset or changed, or you signed in with an emailed link, in the last 14 days. Link your record after that.";
    case "approver_left":
      return "An owner, super admin or finance user was removed or given another role in the last 30 days. Link your record after that.";
    case "cancelled_by_link":
      return "A bank account change was cancelled from an emailed link in the last 30 days. Link your record after that.";
    case "owner_too_new":
      return "You became an owner of this company less than 7 days ago. Link your record after that.";
  }
}

/**
 * Review fix, money L2 (Claude default under the owner's delegation, 5 Dec 2026: a warning, never
 * a refusal): what changes for the owner's own pay, days and leave once linked, shown before the
 * password field. The second sentence is null when someone else can do it.
 */
export function soleOwnerSecondPersonWarning(option: SoleOwnerLinkOption): {
  rule: string;
  nobody: string | null;
} {
  return {
    rule: "Once linked, you can't change your own pay, approve your own days or decide your own leave. An HR user or a super admin sets your pay and decides your leave, and another manager approves your days.",
    nobody:
      option.otherDeciders === 0
        ? "Nobody else in your company is HR or a super admin yet, so your own pay, days and leave will wait until you add one in Settings, Team."
        : null,
  };
}
