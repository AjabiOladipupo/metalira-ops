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
] as const;

export type SoleOwnerLinkState = (typeof SOLE_OWNER_LINK_STATES)[number];

export interface SoleOwnerLinkOption {
  state: SoleOwnerLinkState;
  /** The employee record with the owner's sign-in email, when there is one. */
  workerId: string | null;
  workerName: string | null;
  staffId: string | null;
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
  }
}
