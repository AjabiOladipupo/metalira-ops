/**
 * The location and selfie notices a worker agrees to in the worker app (slice 3.1), and their
 * versions. The version is stored with each consent (worker_consents.notice_version), so we can
 * always show which words a worker agreed to.
 *
 * Versions are "major.minor". The database accepts only versions it knows, so every new version
 * MUST be added to private.consent_notice_known in a migration in the same pull request
 * (tests/rls/worker-consents-inbox.test.ts fails otherwise):
 * - Wording only (clearer words, same meaning): bump the minor ("1.0" -> "1.1"). Consents given
 *   under 1.0 still count.
 * - A change of meaning (what is collected, who sees it, how long it is kept): bump the major
 *   ("1.1" -> "2.0") and private.consent_notice_major too. Consents under the old major stop
 *   counting and the worker is asked again (owner's default, pending their answer, 20 Nov 2026).
 * Keep the old words in git history.
 *
 * Owner decision (20 Nov 2026): a worker who doesn't agree is clocked in by their supervisor.
 */

export const CONSENT_KINDS = ["location", "selfie"] as const;

export type ConsentKind = (typeof CONSENT_KINDS)[number];

export interface ConsentNotice {
  version: string;
  title: string;
  /** Short paragraphs, read top to bottom. */
  body: readonly string[];
  agree: string;
}

export const CONSENT_NOTICES: Record<ConsentKind, ConsentNotice> = {
  location: {
    version: "1.0",
    title: "Location",
    body: [
      "When you clock in or out, the app records where your phone is, once, to check you are at your site.",
      "Your location is not tracked at any other time, and never while you are clocked out.",
      "Your managers and HR see where each clock-in was and whether it was inside your site.",
    ],
    agree: "I agree to share my location when I clock in or out",
  },
  selfie: {
    version: "1.0",
    title: "Selfie",
    body: [
      "When you clock in, the app takes one photo of you to show it was you.",
      "Only your managers and HR see it. Photos are deleted after 90 days unless one is being checked.",
    ],
    agree: "I agree to take a selfie when I clock in",
  },
};

/**
 * The incident photo notice (slice L2.17, owner decision 4 Dec 2026): acknowledged once, the
 * first time a worker adds a photo to an incident report. Stored as a worker_consents row of kind
 * 'incident_photo' with this version. Kept apart from CONSENT_KINDS, which are the clock-in
 * notices. The same version rules apply: a new version needs a row in
 * private.consent_notice_known. Version 2.0 (4 Dec 2026) is the employment lawyer's wording (a
 * notice resting on legitimate interests and legal obligations, never consent): each worker
 * acknowledges it once more before their next photo. The database's photo check (MLINA) accepts
 * an acknowledgement of any version, so a photo already queued offline is never refused for it.
 */
export const INCIDENT_PHOTO_CONSENT_KIND = "incident_photo" as const;

/** The notice with the company's name filled in (wording from the employment lawyer, 4 Dec 2026). */
export function incidentPhotoNotice(companyName: string): ConsentNotice {
  return {
    version: "2.0",
    title: "Photos in incident reports",
    body: [
      `This photo is captured and processed by ${companyName} solely for workplace incident documentation, safety compliance, and operational review under our legitimate interests and legal obligations. Avoid capturing bystanders or sensitive personal data unrelated to the incident.`,
    ],
    agree: "I acknowledge",
  };
}

/** The notice's version, title and button (the body needs the company's name). */
export const INCIDENT_PHOTO_NOTICE: ConsentNotice = incidentPhotoNotice("your company");

/** The major part of a "major.minor" notice version, or null when it isn't one. */
export function consentVersionMajor(version: string): number | null {
  const match = /^(\d{1,3})\.\d{1,3}$/.exec(version);
  return match ? Number(match[1]) : null;
}

/** Whether a stored consent still counts: given under the current major version. */
export function isCurrentConsentVersion(kind: ConsentKind, version: string): boolean {
  return consentVersionMajor(version) === consentVersionMajor(CONSENT_NOTICES[kind].version);
}

export function isConsentKind(value: unknown): value is ConsentKind {
  return typeof value === "string" && (CONSENT_KINDS as readonly string[]).includes(value);
}

/**
 * Whether the owner has confirmed that Metalira's data processing agreement with the AI processor
 * (OpenRouter), with Standard Contractual Clauses, is signed. Until then the notices never say
 * so: they ship with "under strict zero-retention data protection terms" only. Turn it on when
 * the owner confirms (docs/LIRA.md "What PE.1 built"); a change of meaning, so bump APP_NOTICE's
 * major version with it.
 */
export const LIRA_TRANSFER_SCC_CONFIRMED = false;

/**
 * The cross-border AI line (wording from the employment lawyer, 4 Dec 2026), shown in the worker
 * app notice and on Settings > Company > Lira, followed by what is never sent. Security re-review
 * M-2: it names pay figures too, which Lira reads for the payroll team (owner, HR, Finance).
 * "Zero-retention" rests on every model request asking for zero-retention routing
 * (`hostRequestOptions` in src/server/lira/model.ts: `zdr: true`, `data_collection: "deny"`;
 * pinned by tests/unit/lira/model-request-options.test.ts).
 */
export const LIRA_TRANSFER_NOTICE = `To generate operational summaries and shift insights, your name and work activity details, and, when your employer's payroll team asks, your pay figures, are securely transmitted to our external AI processor (OpenRouter) hosted outside Nigeria under ${
  LIRA_TRANSFER_SCC_CONFIRMED ? "Standard Contractual Clauses and " : ""
}strict zero-retention data protection terms.`;

export const LIRA_TRANSFER_NEVER =
  "Never your bank, NIN, BVN, pension numbers, phone, email, photos or location.";

/**
 * The worker app notice (security review M2, 4 Dec 2026): what the app does with a worker's data,
 * shown on the invite screen and, once, to every worker whose latest recorded acknowledgement is
 * of an older version. A notice, not consent: the worker acknowledges reading it ("I
 * acknowledge"); nothing is agreed to or withdrawn. Each acknowledgement is stored with its time
 * and version as a worker_consents row of kind 'app_notice' (public.record_app_notice_reading).
 * Version 1.0 (the invite notice before 4 Dec 2026) was never recorded; 2.0 adds the
 * cross-border AI line. The same version rules apply: a new version needs a row in
 * private.consent_notice_known, and a new major shows the notice again.
 */
export const APP_NOTICE_KIND = "app_notice" as const;

export const APP_NOTICE = {
  version: "2.0",
  title: "Before you start",
  body: [
    "Your company uses this app for your shifts, leave and payslips. Your location is used only while you are clocked in, and only after you agree on the clock-in screen. Your bank, NIN and pension details are stored encrypted and shown only to people your company allows.",
    "Photos you add to an incident report are used only to record and review that incident. Your company's managers see them; a client is never sent them.",
    `${LIRA_TRANSFER_NOTICE} ${LIRA_TRANSFER_NEVER} This happens only when your company turns on Lira, its AI assistant.`,
  ],
  /**
   * Shown above the notice to a worker who joined before this version. From the employment
   * lawyer's wording (4 Dec 2026), softened until the full Worker Privacy Notice exists (security
   * re-review L-4): it points to this notice, which covers each thing it names.
   */
  updated:
    "We have updated this notice to explain how workplace records, incident photos and shift data are processed, including secure cross-border AI processing outside Nigeria, under the Nigeria Data Protection Act 2023. Please read it before continuing.",
  acknowledge: "I acknowledge",
} as const;

/** Whether a recorded acknowledgement of the app notice is of the current major version or later. */
export function appNoticeReadingCurrent(version: string | null): boolean {
  if (version === null) return false;
  const major = consentVersionMajor(version);
  const current = consentVersionMajor(APP_NOTICE.version);
  return major !== null && current !== null && major >= current;
}
