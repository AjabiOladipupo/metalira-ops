import { hasAnyPack, isOwner, type Access } from "@/lib/access";
import { formatDateTime } from "@/lib/dates";
import { last4, maskAccount } from "@/lib/mask";
import type { ManagerRole, Role } from "@/lib/roles";

/**
 * The company's own collection bank account (slice 2.3): the account clients pay invoices into.
 * Pure and browser-safe: roles, masking, the hold, and the preview shown before a request is
 * sent. Nothing here reads the database or an account number at rest.
 *
 * Rules (enforced by the database, migration 20261119110000; repeated here so the screen can
 * say what will happen): owner, admin and finance raise a request; an owner or finance user who
 * is not the requester approves it; the account takes effect 72 hours after approval. The first
 * account, added by an owner while company setup is unfinished, takes effect at once.
 */

/** Who may ask to add or change the account. */
export const COMPANY_BANK_REQUESTERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
] as const satisfies readonly ManagerRole[];
/** Who may approve, reject or stop a request (never their own). */
export const COMPANY_BANK_APPROVERS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];
/** Who may see the account number in full, through an audited reveal. */
export const COMPANY_BANK_REVEALERS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];

/** Hours between approval and the account taking effect. */
export const COMPANY_BANK_HOLD_HOURS = 72;

const HOUR = 3_600_000;

const includes = (list: readonly Role[], who: Access | Role) => hasAnyPack(who, list);

export function canRequestCompanyBank(who: Access | Role): boolean {
  return includes(COMPANY_BANK_REQUESTERS, who);
}
export function canApproveCompanyBank(who: Access | Role): boolean {
  return includes(COMPANY_BANK_APPROVERS, who);
}
export function canRevealCompanyBank(who: Access | Role): boolean {
  return includes(COMPANY_BANK_REVEALERS, who);
}

/** "GTBank ••••4410 · ADEBAYO FACILITY SERVICES LTD": how an account is named everywhere. */
export function formatCompanyAccount(account: {
  bankName: string;
  accountName: string;
  last4: string;
}): string {
  return `${account.bankName} ${maskAccount(account.last4)} · ${account.accountName}`;
}

/**
 * True when `shownLast4` is the last four digits of `accountNumber`. The database has no key, so
 * the server runs this on approval (and invoice code must, before printing it): what the approver saw is what clients
 * will pay into.
 */
export function last4Matches(accountNumber: string, shownLast4: string): boolean {
  return /^\d{4}$/.test(shownLast4) && last4(accountNumber) === shownLast4;
}

/** When an approval at `approvedAt` takes effect. */
export function holdEndsAt(approvedAt: string | Date): Date {
  const at = typeof approvedAt === "string" ? new Date(approvedAt) : approvedAt;
  if (Number.isNaN(at.getTime())) throw new RangeError("Not a date and time");
  return new Date(at.getTime() + COMPANY_BANK_HOLD_HOURS * HOUR);
}

/** True while an approved account is still waiting out its hold. */
export function holdRunning(appliesAfter: string | null, now: string | Date): boolean {
  if (!appliesAfter) return false;
  return Date.parse(appliesAfter) > new Date(now).getTime();
}

/**
 * The hold countdown in words: "2 days 5 hours left", "3 hours left", "Less than an hour left",
 * or null once the hold has ended. Whole hours, rounded up, so it never says less than is left.
 */
export function holdCountdown(appliesAfter: string, now: string | Date): string | null {
  const left = Date.parse(appliesAfter) - new Date(now).getTime();
  if (Number.isNaN(left)) throw new RangeError("Not a date and time");
  if (left <= 0) return null;
  if (left < HOUR) return "Less than an hour left";
  const hours = Math.ceil(left / HOUR);
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const parts = [days > 0 ? plural(days, "day") : null, rest > 0 ? plural(rest, "hour") : null];
  return `${parts.filter(Boolean).join(" ")} left`;
}

/** What the company has on file when a request is being written. */
export interface CompanyBankState {
  /** The account in force now, if any. */
  current: { bankName: string; accountName: string; last4: string } | null;
  /** A request is already waiting for approval or on hold. */
  hasOpenRequest: boolean;
  /** Company setup is finished (`organisations.setup_completed_at` is set). */
  setupCompleted: boolean;
  /**
   * An account has already been approved, or the first-account exception has been used: either
   * way the exception is gone.
   */
  firstAccountUsed: boolean;
}

/**
 * True when a request by `access` would be the first account an owner may add alone: an owner,
 * setup unfinished, and no account approved or added that way before. The database decides
 * (under a lock, so two requests at once can't both use it); this mirrors it for the preview.
 */
export function firstAccountAllowed(access: Access | Role, state: CompanyBankState): boolean {
  return isOwner(access) && !state.setupCompleted && !state.firstAccountUsed;
}

export interface CompanyBankRequestDraft {
  bankName: string;
  accountName: string;
  /** The full number as typed; only its last four digits leave this function. */
  accountNumber: string;
}

export type CompanyBankPreview =
  | { ok: false; reason: string }
  | {
      ok: true;
      /** `first_account`: in use at once. `needs_approval`: a second person, then the hold. */
      mode: "first_account" | "needs_approval";
      /** The new account, masked. */
      newAccount: string;
      /** The account it replaces, masked, or null when there is none. */
      replaces: string | null;
      /** One sentence on who has to act next. */
      approval: string;
      /** One sentence on when clients' invoices start to show it. */
      effective: string;
      /** If approved the moment the request is sent, the earliest the account takes effect. */
      earliestEffectiveAt: string;
      /** The sentences above with what stays the same meanwhile, for a confirm step. */
      lines: string[];
    };

/**
 * What sending this request will change, and when, for the confirm step (and for Lira's
 * confirmation card later). Pure: same inputs, same answer. It never returns the full number.
 */
export function previewCompanyBankRequest(
  draft: CompanyBankRequestDraft,
  access: Access | Role,
  state: CompanyBankState,
  now: string | Date = new Date(),
): CompanyBankPreview {
  if (!canRequestCompanyBank(access)) {
    return {
      ok: false,
      reason: "Only an owner, an admin or finance can ask to change the company bank account.",
    };
  }
  const digits = draft.accountNumber.replace(/[\s-]/g, "");
  const tail = last4(digits);
  if (!/^\d{10}$/.test(digits) || !tail) {
    return { ok: false, reason: "Bank account numbers are 10 digits" };
  }
  const bankName = draft.bankName.trim();
  const accountName = draft.accountName.trim();
  if (!bankName || !accountName) {
    return { ok: false, reason: "Enter the bank name and the account name" };
  }

  const first = firstAccountAllowed(access, state);
  if (!first && state.hasOpenRequest) {
    return {
      ok: false,
      reason:
        "A bank account request is already waiting. Approve, reject or withdraw it before raising another.",
    };
  }

  const newAccount = formatCompanyAccount({ bankName, accountName, last4: tail });
  const replaces = state.current ? formatCompanyAccount(state.current) : null;
  const at = new Date(now);

  if (first) {
    const approval =
      "This is your first account and setup is not finished, so it needs no second approver. It is recorded in the audit log.";
    const effective = "Clients pay into it as soon as you add it.";
    return {
      ok: true,
      mode: "first_account",
      newAccount,
      replaces,
      approval,
      effective,
      earliestEffectiveAt: at.toISOString(),
      lines: [approval, effective],
    };
  }

  const earliest = holdEndsAt(at);
  const approval =
    "An owner or finance user other than you must approve it. Nothing changes until they do.";
  const effective = `It takes effect ${COMPANY_BANK_HOLD_HOURS} hours after approval: ${formatDateTime(earliest)} Lagos time at the earliest.`;
  const meanwhile = replaces
    ? `Until then invoices keep showing ${replaces}.`
    : "Until then invoices show no bank account.";
  return {
    ok: true,
    mode: "needs_approval",
    newAccount,
    replaces,
    approval,
    effective,
    earliestEffectiveAt: earliest.toISOString(),
    lines: [approval, effective, meanwhile],
  };
}

// ---------------------------------------------------------------------------
// The solo path (Freelancer pack FP.3, owner decisions of 2 Dec 2026)
// ---------------------------------------------------------------------------
// An owner who is the company's only approver (no second owner, no finance user) may confirm
// their own change after signing in again. It takes effect 7 days later; an email with a cancel
// link goes to the owner, and invoice screens show a banner meanwhile. The database decides and
// enforces all of it (migration 20261203130000); this is what the screen says.

/** Days between a solo confirmation and the account taking effect. */
export const SOLO_HOLD_DAYS = 7;
/** How recent the sign-in must be to confirm alone. */
export const SOLO_FRESH_SIGN_IN_MINUTES = 5;

export const SOLO_BANK_STATUSES = [
  "open",
  "not_owner",
  "other_approver",
  "no_account",
  "too_new",
  "email_changed",
  "approver_left",
  "recent_recovery",
  "cancelled_by_link",
  "recent_solo_change",
] as const;
export type SoloBankStatus = (typeof SOLO_BANK_STATUSES)[number];

/** Why the solo path is closed, in the screen's words. */
export const SOLO_BLOCKED: Record<Exclude<SoloBankStatus, "open">, string> = {
  not_owner: "Only an owner can confirm a change alone.",
  other_approver: "Another owner or finance user can approve this, so it needs them.",
  no_account: "The company has no account in use yet, so this needs a second approver.",
  too_new:
    "You became an owner of this company less than 7 days ago, so you can't confirm a change alone yet.",
  email_changed:
    "Your sign-in email was changed in the last 14 days, so you can't confirm a change alone yet.",
  approver_left:
    "An owner or finance user was removed or given another role in the last 30 days, so this needs a second approver for now.",
  recent_recovery:
    "Your password was reset or changed, or you signed in with an emailed link, in the last 14 days. You can confirm a change alone 14 days after the last one.",
  cancelled_by_link:
    "A change was cancelled from the emailed link in the last 30 days, so this needs a second approver for now.",
  recent_solo_change:
    "The account was changed alone in the last 30 days. Wait, or add a second owner or finance user.",
};

/** Reads the database's answer; anything unknown counts as closed. */
export function parseSoloStatus(value: unknown): SoloBankStatus {
  return (SOLO_BANK_STATUSES as readonly unknown[]).includes(value)
    ? (value as SoloBankStatus)
    : "not_owner";
}

/** "Your bank account on invoices changes to ••••1234 on 9 Dec 2026, 10:00." */
export function soloBannerText(newLast4: string, appliesAfter: string): string {
  return `Your bank account on invoices changes to ${maskAccount(newLast4)} on ${formatDateTime(appliesAfter)}.`;
}

// ---------------------------------------------------------------------------
// A new member (owner decision, 3 Dec 2026)
// ---------------------------------------------------------------------------
// When the approver or the requester joined the company less than 7 days before the approval,
// the change waits 7 days instead of 72 hours, and every owner is emailed a cancel link and a
// reminder, as on the solo path. The database decides from the membership dates.

/** Days a member counts as new for the company bank account. */
export const NEW_MEMBER_DAYS = 7;

/** True when a membership that began at `joinedAt` is still new at `now`. */
export function joinedRecently(joinedAt: string | null, now: string | Date): boolean {
  if (!joinedAt) return false;
  const joined = Date.parse(joinedAt);
  if (Number.isNaN(joined)) return false;
  return new Date(now).getTime() - joined < NEW_MEMBER_DAYS * 86_400_000;
}

/** Shown to an approver before they approve a change that will get the longer hold. */
export const NEW_MEMBER_HOLD_NOTE =
  "You became an owner or finance user, or the person who asked joined, less than 7 days ago, so if you approve, it waits 7 days instead of 72 hours and every owner is emailed a link to cancel it.";

/** What the cancel page's button returns (src/server/billing/solo-bank-cancel-actions.ts). */
export type SoloCancelState = { ok: boolean; message: string } | null;
