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

/**
 * Said when the Ask form's Bank section is ticked and the company can't fill the three steps
 * (review L1). Plain words, no names.
 */
export const BANK_STEP_WARNING =
  "Your company has fewer than three people who could ask, apply and approve a bank account. Ask for everything except the bank account here, then add the bank account in People, Change bank details, where two people are enough.";

/** What happens to the bank details when the rest is applied without them. */
export const BANK_DISCARD_SENTENCE =
  "If the bank account is left out, the bank details the employee entered are discarded and they will need to type them again.";

/** A person in the company, as far as the bank account's three steps go. */
export interface BankStepMember {
  userId: string;
  packs: readonly string[];
  /** An owner has confirmed their HR or Finance (CR.2, MLCR8). */
  confirmed: boolean;
  /** The custom role's areas; null for the built-in roles, which show every part. */
  areas: readonly string[] | null;
  /** The employee record this login is linked to, if any. */
  workerId: string | null;
}

export interface BankStepCount {
  /** People other than the asker who could apply the account (owner, super admin, HR; People shown). */
  appliers: number;
  /** People other than the asker who could approve it (the same, plus Finance, confirmed). */
  approvers: number;
  /** Distinct people other than the asker who could do either. */
  others: number;
  /** Three different people can ask, apply and approve: the asker plus an applier and an approver. */
  enough: boolean;
}

/**
 * Whether three different people can do a bank account's three steps for one link (slice 11.11,
 * security review L1): the one who asks (`askerUserId`), one who applies it (owner, super admin or
 * HR with People shown) and one who approves the bank change (owner, super admin, or HR or
 * Finance an owner has confirmed; People shown). The employee's own login does neither, and the
 * asker does neither (MLWDA, MLWDB). Counts only, never names. The database decides; this only
 * tells the person asking, before they send a link that can't be finished, so it never loosens
 * anything.
 */
export function bankStepPeople(
  askerUserId: string,
  workerId: string,
  members: readonly BankStepMember[],
): BankStepCount {
  const sees = (m: BankStepMember) => m.areas === null || m.areas.includes("people");
  const applies = new Set<string>();
  const approves = new Set<string>();
  for (const m of members) {
    if (m.userId === askerUserId || m.workerId === workerId || !sees(m)) continue;
    const top = m.packs.includes("owner") || m.packs.includes("super_admin");
    if (top || m.packs.includes("hr")) applies.add(m.userId);
    if (top || ((m.packs.includes("hr") || m.packs.includes("finance")) && m.confirmed)) {
      approves.add(m.userId);
    }
  }
  const others = new Set([...applies, ...approves]).size;
  return {
    appliers: applies.size,
    approvers: approves.size,
    others,
    enough: applies.size >= 1 && approves.size >= 1 && others >= 2,
  };
}
