import { CUSTOMER_DPA_TEXT, WORKER_PRIVACY_NOTICE_TEXT } from "./texts.generated";

/**
 * The legal documents the app shows (slice 9.3; owner decision 11, 11 Dec 2026: Claude drafts
 * them, the owner's lawyer approves them before they ship). The texts are the Markdown files in
 * docs/legal/, copied into ./texts.generated.ts by scripts/legal/sync-texts.mjs (a unit test
 * fails while they differ).
 *
 * Kept as code constants, not a table (Claude default under the owner's delegation, 12 Dec 2026):
 * the words ship with the code that shows them, every version stays in git history, and the
 * database only needs to know which versions exist (private.legal_document_known, in the same
 * pull request as a new version) so it can refuse an acceptance of anything else.
 *
 * Versions are "major.minor". 0.x is a draft for the lawyer; the lawyer's approved text becomes
 * 1.0. A new major version of the DPA is shown to owners once to accept; a minor one (wording
 * only, same meaning) keeps the acceptance.
 *
 * Whether the texts are approved is the server-only setting LEGAL_DOCS_APPROVED
 * (src/server/legal/approved.ts), never decided here: this module is safe in client bundles.
 */

export type LegalDocumentKey = "worker_privacy" | "customer_dpa";

export interface LegalDocument {
  key: LegalDocumentKey;
  title: string;
  /** "major.minor". */
  version: string;
  /** The public page that shows it. */
  path: string;
  /** Markdown, with {{PAYMENTS_PROVIDER}} where the provider's name goes. */
  text: string;
}

export const WORKER_PRIVACY_NOTICE: LegalDocument = {
  key: "worker_privacy",
  title: "Worker Privacy Notice",
  version: "0.1",
  path: "/legal/worker-privacy",
  text: WORKER_PRIVACY_NOTICE_TEXT,
};

export const CUSTOMER_DPA: LegalDocument = {
  key: "customer_dpa",
  title: "Data Processing Agreement",
  version: "0.1",
  path: "/legal/dpa",
  text: CUSTOMER_DPA_TEXT,
};

export const LEGAL_DOCUMENTS: readonly LegalDocument[] = [WORKER_PRIVACY_NOTICE, CUSTOMER_DPA];

/** The placeholder for the bank-account lookup provider's name, filled in on the server. */
export const PAYMENTS_PROVIDER_TOKEN = "{{PAYMENTS_PROVIDER}}";

/** The major part of a "major.minor" version, or null when it isn't one. */
export function legalVersionMajor(version: string): number | null {
  const match = /^(\d{1,3})\.\d{1,3}$/.exec(version);
  return match ? Number(match[1]) : null;
}

/** A 0.x version is a draft for the lawyer. */
export function isDraftVersion(version: string): boolean {
  return legalVersionMajor(version) === 0;
}

/**
 * Whether a document counts as approved (review M1): the lawyer's approval switch is on AND its
 * version isn't a 0.x draft. The database agrees: it knows only approved versions
 * (private.legal_document_known) and refuses any 0.x (MLLG2).
 */
export function legalTextApproved(doc: Pick<LegalDocument, "version">, switchOn: boolean): boolean {
  return switchOn && !isDraftVersion(doc.version);
}

/**
 * Whether a page shows the "Draft" badge: always, unless the lawyer's approval is switched on
 * (LEGAL_DOCS_APPROVED) and the version isn't a 0.x draft.
 */
export function showsDraftBadge(doc: Pick<LegalDocument, "version">, approved: boolean): boolean {
  return !approved || isDraftVersion(doc.version);
}

/**
 * What Settings > Company details > Data protection asks of the company (slice 9.3):
 * - "finalising": the switch is off, or the DPA is still a 0.x draft; nothing is recorded, nothing blocks ("The DPA is being
 *   finalised; you'll be asked to accept it").
 * - "accepted": the company accepted this major version (or a later one).
 * - "ask": the DPA is approved and no acceptance of this major version is recorded: owners are asked.
 */
export type DpaState = "finalising" | "accepted" | "ask";

export function dpaState(
  approved: boolean,
  acceptedVersions: readonly string[],
  current: string = CUSTOMER_DPA.version,
): DpaState {
  if (!legalTextApproved({ version: current }, approved)) return "finalising";
  const major = legalVersionMajor(current);
  const accepted = acceptedVersions.some((v) => {
    const m = legalVersionMajor(v);
    return m !== null && major !== null && m >= major;
  });
  return accepted ? "accepted" : "ask";
}
