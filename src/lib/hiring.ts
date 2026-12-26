import type { ManagerRole } from "@/lib/roles";

/**
 * Slice 5.4a, openings and applicants (docs/PHASE_12_WAVE_5.md). Isomorphic. Owner, super admin and HR
 * only. Only what is needed to shortlist is kept. The database repeats every rule.
 */
export const HIRING_ROLES = [
  "owner",
  "super_admin",
  "hr",
] as const satisfies readonly ManagerRole[];

export const HIRING_PATH = "/app/people/hiring";
export const openingPath = (id: string) => `${HIRING_PATH}/${id}`;
export const applicantPath = (id: string) => `${HIRING_PATH}/applicants/${id}`;

export const CV_BUCKET = "applicant-cvs";
export const MAX_CV_BYTES = 5 * 1024 * 1024;
export const CV_HINT =
  "PDF, 5 MB or less. Ask for one without a photo, date of birth or ID numbers.";

/** Said beside every free text box. */
export const KEEP_OUT =
  "Keep out health, religion, age, state of origin and ID, bank or pension numbers.";

export const STAGES = [
  "new",
  "shortlisted",
  "interview",
  "offer",
  "hired",
  "not_successful",
  "withdrawn",
] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_WORDS: Record<Stage, string> = {
  new: "New",
  shortlisted: "Shortlisted",
  interview: "Interview",
  offer: "Offer",
  hired: "Hired",
  not_successful: "Not successful",
  withdrawn: "Withdrawn",
};

/** Months an unsuccessful application is kept from the decision (the owner's lawyer, 26 Dec 2026). */
export const KEPT_MONTHS = 6;

/** The day an unsuccessful application is deleted, `YYYY-MM-DD` (month ends clamp, as Postgres does). */
export function deletedOn(decidedAt: string): string {
  const at = new Date(decidedAt);
  const day = at.getUTCDate();
  const due = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + KEPT_MONTHS, 1));
  const last = new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth() + 1, 0)).getUTCDate();
  due.setUTCDate(Math.min(day, last));
  return due.toISOString().slice(0, 10);
}

export const isUnsuccessful = (stage: Stage) => stage === "not_successful" || stage === "withdrawn";

export interface Opening {
  id: string;
  title: string;
  description: string | null;
  departmentId: string | null;
  siteId: string | null;
  positions: number;
  status: "open" | "closed";
  /** Slice 5.4b: the public link's code, null while there is none. */
  publicCode: string | null;
  privacyEmail: string | null;
  privacyUrl: string | null;
}

export type StageCounts = Record<Stage, number>;

export const noCounts = (): StageCounts =>
  Object.fromEntries(STAGES.map((s) => [s, 0])) as StageCounts;

export function countWords(c: StageCounts): string {
  const all = STAGES.reduce((n, s) => n + c[s], 0);
  const waiting = c.new + c.shortlisted + c.interview + c.offer;
  return `${all} ${all === 1 ? "applicant" : "applicants"}, ${waiting} still in the running, ${c.hired} hired`;
}

export interface Applicant {
  id: string;
  openingId: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  summary: string | null;
  stage: Stage;
  decidedAt: string | null;
  holdReason: string | null;
  cvFileName: string | null;
  /** Sent in by the person through the public page (slice 5.4b). */
  fromPage: boolean;
  createdAt: string;
}
