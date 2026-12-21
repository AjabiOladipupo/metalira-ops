/**
 * Details links (slice 11.11): an existing employee fills in some sections of their own details
 * through a link. Pure and client safe. The database is the authority (migration
 * 20261223130000_self_details_links.sql); this file is the words and the small rules both sides
 * share.
 *
 * A link belongs to one employee. It asks for some of four sections, works once for 7 days, and
 * only for a person who also types the phone number the company holds (or their staff ID when the
 * phone is shared or missing). Nothing changes until the owner, a super admin or HR reviews what
 * came back; bank details then wait for a second person (CLAUDE.md rule 10).
 */

export const DETAIL_SECTIONS = ["personal", "tax", "pension", "bank"] as const;
export type DetailSection = (typeof DETAIL_SECTIONS)[number];

export const DETAIL_SECTION_LABELS: Record<DetailSection, string> = {
  personal: "About you",
  tax: "NIN and tax",
  pension: "Pension",
  bank: "Bank account",
};

export const DETAIL_SECTION_HINTS: Record<DetailSection, string> = {
  personal: "Date of birth, home address and emergency contact.",
  tax: "NIN, the state they pay tax in and the National Housing Fund.",
  pension: "Pension fund (PFA) and RSA PIN.",
  bank: "Bank and account number. Someone other than you applies it after the bank's name check, and a third person approves it before it is used.",
};

/** What the company already holds, as far as the sections go. Presence only, never a value. */
export interface DetailsOnFile {
  dateOfBirth: boolean;
  homeAddress: boolean;
  nextOfKin: boolean;
  nin: boolean;
  taxState: boolean;
  pfaName: boolean;
  rsaPin: boolean;
  bankAccount: boolean;
}

/** The sections with something still missing, in form order. */
export function missingSections(onFile: DetailsOnFile): DetailSection[] {
  const out: DetailSection[] = [];
  if (!onFile.dateOfBirth || !onFile.homeAddress || !onFile.nextOfKin) out.push("personal");
  if (!onFile.nin || !onFile.taxState) out.push("tax");
  if (!onFile.pfaName || !onFile.rsaPin) out.push("pension");
  if (!onFile.bankAccount) out.push("bank");
  return out;
}

/** Plain names for what payroll still lacks: a bank account and an RSA PIN. */
export function payrollGaps(onFile: DetailsOnFile): ("bank account" | "RSA PIN")[] {
  const out: ("bank account" | "RSA PIN")[] = [];
  if (!onFile.bankAccount) out.push("bank account");
  if (!onFile.rsaPin) out.push("RSA PIN");
  return out;
}

export function isDetailSection(value: unknown): value is DetailSection {
  return typeof value === "string" && (DETAIL_SECTIONS as readonly string[]).includes(value);
}

/** The section as it reads inside a sentence ("NIN and tax" keeps its capitals). */
const SECTION_PHRASES: Record<DetailSection, string> = {
  personal: "about you",
  tax: "NIN and tax",
  pension: "pension",
  bank: "bank account",
};

/** "pension and bank account": the sections in form order, for the middle of a sentence. */
export function sectionsPhrase(sections: readonly DetailSection[]): string {
  const names = DETAIL_SECTIONS.filter((s) => sections.includes(s)).map((s) => SECTION_PHRASES[s]);
  if (names.length === 0) return "";
  if (names.length === 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "Pension and bank account": the same, starting a sentence. */
export function sectionsSentence(sections: readonly DetailSection[]): string {
  const text = sectionsPhrase(sections);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export type DetailLinkStatus = "sent" | "submitted" | "applied" | "cancelled";
/** What a list shows: the stored status, or "expired" for an unused link past its date. */
export type DetailLinkListStatus = DetailLinkStatus | "expired";

export function detailLinkListStatus(
  status: DetailLinkStatus,
  expiresAt: string,
  now: Date = new Date(),
): DetailLinkListStatus {
  return status === "sent" && Date.parse(expiresAt) <= now.getTime() ? "expired" : status;
}

export const DETAIL_LINK_STATUS_LABELS: Record<DetailLinkListStatus, string> = {
  sent: "Waiting for them",
  submitted: "Waiting for your review",
  applied: "Applied",
  cancelled: "Cancelled",
  expired: "Expired",
};

/**
 * Where a bank change that came from a details link came from, for the approver (review M1): who
 * asked for the details, who applied them, the name the employee typed against the employee's
 * name, and the name the bank gave. The issuer, the reviewer and the approver are three people.
 */
export interface BankChangeOrigin {
  issuedByName: string;
  reviewedByName: string;
  /** The name on the account as the employee typed it. */
  typedAccountName: string | null;
}

export function bankChangeOriginSentences(
  origin: BankChangeOrigin,
  workerName: string,
  bankAccountName: string,
): string[] {
  const typed = origin.typedAccountName?.trim();
  return [
    `Asked for by ${origin.issuedByName}; applied by ${origin.reviewedByName}. Neither of them can approve it.`,
    typed
      ? `The employee typed the account name ${typed}. The bank says ${bankAccountName}. The employee is ${workerName}.`
      : `The bank says the account name is ${bankAccountName}. The employee is ${workerName}.`,
  ];
}

/** What the person types to show the link is theirs. */
export type DetailCheckKind = "phone" | "staff_id";

export function isCheckKind(value: unknown): value is DetailCheckKind {
  return value === "phone" || value === "staff_id";
}

export const CHECK_LABELS: Record<DetailCheckKind, { label: string; hint: string }> = {
  phone: {
    label: "Your phone number",
    hint: "The number your employer has for you.",
  },
  staff_id: {
    label: "Your staff ID",
    hint: "The staff ID your employer gave you.",
  },
};

/** Details links: /onboard/details/<64 hex characters>. */
export const DETAILS_LINK_PATH = "/onboard/details";

export function detailsLinkPath(token: string): string {
  return `${DETAILS_LINK_PATH}/${token}`;
}

export function isDetailsToken(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** The links a company may ask for in 24 hours, and for one person (the database's own caps). */
export const DETAIL_LINKS_PER_COMPANY_DAY = 100;
export const DETAIL_LINKS_PER_PERSON_DAY = 5;
