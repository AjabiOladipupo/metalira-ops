import { hasAnyPack, type Access } from "@/lib/access";
import {
  matchCompanyName,
  nameTokens,
  tokenSimilarity,
  type NameMatch,
} from "@/lib/bank-name-match";
import { formatDate, lagosToday } from "@/lib/dates";
import type { ManagerRole, Role } from "@/lib/roles";

/**
 * Company bank-details verification (slice 9.5; owner decision 3, 11 Dec 2026). Pure and
 * browser-safe: who may do what, how the names are compared, a verification's status, and the
 * words invoices print about the account. The database enforces the same rules (migration
 * 20261212160000_bank_verification.sql).
 *
 * A person shows the company's documents (a registered business: its CAC documents; an
 * unregistered business: an identity document, whose name must be the same as the account's), the
 * server asks the bank network for the account name, and a different person of the company's own
 * staff checks the documents and approves. Metalira staff never review them.
 */

/** Who may approve (owner decision 3). Never the person who sent the documents. */
export const BANK_VERIFICATION_APPROVERS = [
  "owner",
  "super_admin",
  "ops_manager",
  "finance",
] as const satisfies readonly ManagerRole[];

/**
 * Who may send documents and read the verification: the approvers and admins, who may already
 * ask to change the account (Claude default under the owner's delegation, 12 Dec 2026).
 */
export const BANK_VERIFICATION_MEMBERS = [
  "owner",
  "super_admin",
  "admin",
  "ops_manager",
  "finance",
] as const satisfies readonly ManagerRole[];

export function canSeeBankVerification(who: Access | Role): boolean {
  return hasAnyPack(who, BANK_VERIFICATION_MEMBERS);
}
export function canApproveBankVerification(who: Access | Role): boolean {
  return hasAnyPack(who, BANK_VERIFICATION_APPROVERS);
}

export const BUSINESS_TYPES = ["registered", "unregistered"] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

export const BUSINESS_TYPE_LABEL: Record<BusinessType, string> = {
  registered: "Registered business (CAC)",
  unregistered: "Not registered (identity document)",
};

export const DOCUMENT_KINDS = [
  "registration_certificate",
  "registration_status",
  "identity_document",
  "other",
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/**
 * The document kinds each business type may send. The names of CAC documents are left general on
 * purpose (confirm the list with an adviser: docs/RULES_NIGERIA.md "Bank account verification
 * documents").
 */
export const DOCUMENT_KINDS_FOR: Record<BusinessType, readonly DocumentKind[]> = {
  registered: ["registration_certificate", "registration_status", "other"],
  unregistered: ["identity_document", "other"],
};

/** The kind each business type must include at least once. */
export const REQUIRED_KIND: Record<BusinessType, DocumentKind> = {
  registered: "registration_certificate",
  unregistered: "identity_document",
};

export const DOCUMENT_KIND_LABEL: Record<DocumentKind, string> = {
  registration_certificate: "CAC certificate of registration",
  registration_status: "CAC status report or other CAC document",
  identity_document: "Identity document",
  other: "Other supporting document",
};

export const MAX_VERIFICATION_FILES = 5;

// ---------------------------------------------------------------------------
// Comparing names
// ---------------------------------------------------------------------------

export type NameResult = "match" | "partial" | "mismatch";

export const NAME_RESULT_LABEL: Record<NameResult, string> = {
  match: "Names match",
  partial: "Close, not the same",
  mismatch: "Names don't match",
};

const fromMatch = (m: NameMatch["result"]): NameResult =>
  m === "match" ? "match" : m === "near" ? "partial" : "mismatch";

/** Titles and honorifics, left out of a person's name (as src/lib/bank-name-match.ts). */
const TITLES = new Set([
  "MR",
  "MRS",
  "MS",
  "MISS",
  "DR",
  "ENGR",
  "CHIEF",
  "PROF",
  "ALHAJI",
  "ALHAJA",
  "ALH",
  "HAJIA",
  "PASTOR",
  "REV",
  "BARR",
  "HON",
  "SIR",
  "PRINCE",
  "PRINCESS",
]);

function personWords(name: string): string[] {
  return nameTokens(name).filter((t) => !TITLES.has(t));
}

/**
 * Two people's full names: `match` when they hold the same words in any order (after case,
 * accents, punctuation and titles are set aside); `partial` when every word of the shorter name is
 * in the longer one (a middle name on one side only) or the words differ by a small misspelling;
 * `mismatch` otherwise. No other rule: nothing is guessed about which word is the surname.
 */
export function matchPersonFullNames(a: string, b: string): NameResult {
  const x = personWords(a);
  const y = personWords(b);
  if (x.length === 0 || y.length === 0) return "mismatch";
  const sorted = (w: string[]) => [...w].sort().join(" ");
  if (sorted(x) === sorted(y)) return "match";
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < 2) return "mismatch";
  const left = [...long];
  let close = 0;
  for (const word of short) {
    const exact = left.indexOf(word);
    if (exact >= 0) {
      left.splice(exact, 1);
      continue;
    }
    const near = left.findIndex((w) => tokenSimilarity(word, w) >= 0.75);
    if (near < 0) return "mismatch";
    left.splice(near, 1);
    close += 1;
  }
  return close <= 1 ? "partial" : "mismatch";
}

/** A business's name (on its CAC documents) against another name, by the bank-name rules. */
export function matchBusinessNames(a: string, b: string): NameResult {
  return fromMatch(matchCompanyName(a, [b]).result);
}

export interface NameComparison {
  /** The name on the documents against the account name (the bank's, or the account's own). */
  documentMatch: NameResult;
  /** The company's legal or trading name against the account name; null without a name. */
  companyMatch: NameResult | null;
  /** The name on the documents against the company's legal or trading name; null without one. */
  documentCompanyMatch: NameResult | null;
}

/**
 * The comparisons a submission records (documented in docs/PHASE_9.md "What 9.5 built"):
 * - registered: the CAC name and the account name by the company rules (case, punctuation,
 *   "&"/"and", LTD/LIMITED and the other suffixes, legal-form words set aside);
 * - unregistered: the identity document's name and the account name as two people's names (any
 *   word order, titles set aside). Only an exact `match` may be approved (owner decision 3).
 * The company's own names (Settings > Company) are compared with the company rules either way,
 * and are shown to the approver; they never block.
 */
export function compareNames(input: {
  businessType: BusinessType;
  documentName: string;
  accountName: string;
  companyNames: readonly (string | null | undefined)[];
}): NameComparison {
  const names = input.companyNames.map((n) => n?.trim() ?? "").filter(Boolean);
  const documentMatch =
    input.businessType === "registered"
      ? matchBusinessNames(input.accountName, input.documentName)
      : matchPersonFullNames(input.documentName, input.accountName);
  return {
    documentMatch,
    companyMatch:
      names.length > 0 ? fromMatch(matchCompanyName(input.accountName, names).result) : null,
    documentCompanyMatch:
      names.length > 0 ? fromMatch(matchCompanyName(input.documentName, names).result) : null,
  };
}

/** Whether a comparison can be sent and approved: never a mismatch; unregistered only a match. */
export function namesAcceptable(type: BusinessType, documentMatch: NameResult): boolean {
  return documentMatch === "match" || (type === "registered" && documentMatch === "partial");
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export type VerificationDecisionKind =
  "approved" | "rejected" | "withdrawn" | "solo_approved" | "cancelled" | "reverted";

export type VerificationStatus =
  "pending" | "on_hold" | "verified" | "lapsed" | "rejected" | "withdrawn" | "cancelled";

export const VERIFICATION_STATUS_LABEL: Record<VerificationStatus | "none", string> = {
  none: "Needs verification",
  pending: "Waiting for a second person",
  on_hold: "Approved, on hold for 7 days",
  verified: "Verified",
  lapsed: "Waiting again (the cancel-link email didn't go in time)",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  cancelled: "Cancelled from the emailed link",
};

export interface DecisionRow {
  id: string;
  decision: VerificationDecisionKind;
  createdAt: string;
  holdEndsAt: string | null;
  notifiedAt: string | null;
}

/**
 * A verification's status at `at` from its decisions: the same rule as the database's
 * `private.bank_verification_state` (tests compare them).
 */
export function verificationStatus(
  decisions: readonly DecisionRow[],
  at: Date | string = new Date(),
): { status: VerificationStatus; verifiedAt: string | null; decisionId: string | null } {
  const t = new Date(at).getTime();
  const latest = [...decisions]
    .filter((d) => Date.parse(d.createdAt) <= t)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? 1 : -1))[0];
  if (!latest || latest.decision === "reverted") {
    return { status: "pending", verifiedAt: null, decisionId: latest?.id ?? null };
  }
  // A held approval (solo, or approved with someone new, rule 10's 7 days) counts once its hold
  // ended and its email with the cancel link went.
  if (latest.holdEndsAt !== null) {
    const ends = Date.parse(latest.holdEndsAt);
    if (ends > t) return { status: "on_hold", verifiedAt: null, decisionId: latest.id };
    if (latest.notifiedAt !== null && Date.parse(latest.notifiedAt) <= t) {
      return { status: "verified", verifiedAt: latest.holdEndsAt, decisionId: latest.id };
    }
    return { status: "lapsed", verifiedAt: null, decisionId: latest.id };
  }
  if (latest.decision === "approved") {
    return { status: "verified", verifiedAt: latest.createdAt, decisionId: latest.id };
  }
  // A solo approval always has a hold (handled above); the rest close the verification.
  if (latest.decision === "solo_approved") {
    return { status: "lapsed", verifiedAt: null, decisionId: latest.id };
  }
  return { status: latest.decision, verifiedAt: null, decisionId: latest.id };
}

/** Statuses that keep a new submission for the same account out. */
export function verificationOpen(status: VerificationStatus): boolean {
  return (
    status === "pending" || status === "on_hold" || status === "lapsed" || status === "verified"
  );
}

/** Statuses an approver (or the solo path) may decide. */
export function verificationDecidable(status: VerificationStatus): boolean {
  return status === "pending" || status === "lapsed";
}

/** The solo path's reasons, from the database, in words. */
export const SOLO_BLOCKER_LABEL: Record<string, string> = {
  not_owner: "Only an owner can confirm alone.",
  other_approver:
    "Someone else can approve (another owner, a super admin, an ops manager or Finance), so they must.",
  approver_left:
    "An owner, super admin or Finance user was removed or changed in the last 30 days, so a second person must approve.",
  too_new: "You became an owner less than 7 days ago, so a second person must approve.",
  email_changed: "Your email address changed in the last 14 days, so a second person must approve.",
  recent_recovery:
    "Your password was reset, or an emailed sign-in link was used, in the last 14 days, so a second person must approve.",
  cancelled_by_link:
    "A change was cancelled from an emailed link in the last 30 days, so a second person must approve.",
  held_account:
    "This account's own change was confirmed alone or held for someone new, so a second person must verify it.",
};

// ---------------------------------------------------------------------------
// What invoices print
// ---------------------------------------------------------------------------

/** What the account check means for one invoice, decided at the moment its posting read the account. */
export type BankTrust =
  | {
      kind: "verified";
      /** The Lagos date the verification counted from. */
      verifiedOn: string;
      businessType: BusinessType;
      /** The bank network's name for the account matched the documents (a real bank answer). */
      bankNameChecked: boolean;
    }
  /** Not verified, before verification is required: the account prints with the old disclaimer. */
  | { kind: "unverified" }
  /** Not verified, once required: the account is left off. */
  | { kind: "withheld" };

/** What an invoice stored at posting (`invoices.bank_trust` and its columns, review fix M5). */
export interface StoredBankTrust {
  bank_trust: string | null;
  bank_verified_at: string | null;
  bank_trust_business_type: string | null;
  bank_name_checked: boolean | null;
}

/**
 * The trust an invoice prints, from what its posting stored (rule 5: never worked out again).
 * Invoices posted before 9.5 stored nothing: the account with the old line.
 */
export function bankTrustFromStored(row: StoredBankTrust): BankTrust {
  if (row.bank_trust === "withheld") return { kind: "withheld" };
  if (row.bank_trust === "verified" && row.bank_verified_at) {
    return {
      kind: "verified",
      verifiedOn: lagosToday(new Date(row.bank_verified_at)),
      businessType: row.bank_trust_business_type === "unregistered" ? "unregistered" : "registered",
      bankNameChecked: row.bank_name_checked === true,
    };
  }
  return { kind: "unverified" };
}

/** The line under the account on the invoice email, reminders and the PDF. */
export function bankTrustLine(trust: BankTrust, companyName: string): string {
  if (trust.kind === "verified") {
    const what =
      trust.businessType === "registered"
        ? `${companyName}'s registration documents`
        : `the identity document ${companyName} gave`;
    const bank = trust.bankNameChecked
      ? ", and it matched the bank's own name for the account"
      : "";
    return `Account name checked against ${what} on ${formatDate(trust.verifiedOn)}${bank}. Metalira Ops doesn't check the documents itself, and never holds or moves your money. If this isn't the account you usually pay ${companyName} into, confirm it with them by phone before paying.`;
  }
  if (trust.kind === "withheld") return bankWithheldLine(companyName);
  return `Metalira Ops doesn't check bank details. If the account above isn't the one you usually pay ${companyName} into, confirm it with them by phone before paying.`;
}

/** In place of the account, when it is withheld. */
export function bankWithheldLine(companyName: string): string {
  return `Bank details not yet verified. Contact ${companyName} for the account to pay into.`;
}
