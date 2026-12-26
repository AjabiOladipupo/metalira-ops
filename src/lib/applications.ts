import { z } from "zod";

import type { LegalDocument } from "@/lib/legal/documents";

/**
 * Slice 5.4b, the public application page (docs/PHASE_12_WAVE_5.md). Isomorphic. Locked until the owner's
 * lawyer approves the notice: the database knows no approved version yet (private.applicant_notice_version),
 * the server also needs LEGAL_DOCS_APPROVED, and a 0.x version never counts.
 */
export const APPLY_PATH = "/apply";

/** Smaller than HR's own 5 MB: strangers share the company's and everyone's storage. */
export const MAX_PUBLIC_CV_BYTES = 2 * 1024 * 1024;
export const CV_TOO_BIG = "Attach your CV as a PDF of 2 MB or less.";
export const MAX_APPLICATION_BYTES = MAX_PUBLIC_CV_BYTES + 100 * 1024;

/** The words above "Send application". The same as docs/legal/applicant-notice.md (a test compares). */
export const APPLICANT_NOTICE = {
  version: "0.1",
  paragraphs: [
    "{company} decides what happens to your details. Metalira Ops, the software it uses, keeps them for {company} and uses them for nothing else.",
    "What is kept: your name, your email address or phone number, your message and your CV. Leave out health, religion, age, state of origin, your photo and any ID, bank or pension number, in your CV too.",
    "Why: to decide whether to take your application further for this job, and to write to or call you about it. The basis is the steps you ask for before a contract, and {company}'s interest in choosing who to hire. It isn't used for other jobs, and no computer decides anything about you.",
    "Who sees it: the people at {company} who handle hiring. It is stored on computers outside Nigeria.",
    "How long: if you aren't successful, it is deleted 6 months after that decision, or later only while a dispute about it is open. If nobody has moved your application for 12 months, it counts as unsuccessful. If you're hired, {company} keeps it until it deletes it.",
    "Your rights: you can ask to see, correct or delete your details, or object to their use. Write to {contact}. You can also complain to the Nigeria Data Protection Commission.",
  ],
} as const satisfies Pick<LegalDocument, "version"> & { paragraphs: readonly string[] };

export const applicantNotice = (company: string, contact: string): string[] =>
  APPLICANT_NOTICE.paragraphs.map((p) =>
    p.split("{company}").join(company).split("{contact}").join(contact),
  );

/** One sentence for every reason an application isn't taken: locked, closed, unknown, too many tries. */
export const NOT_TAKING =
  "This page can't take your application now. Try again later, or ask the company.";

export const NO_CV_ROOM = "CVs can't be attached just now. You can still apply without one.";

export const NO_CV_WRITE_INSTEAD =
  "Your CV can't be attached just now. Write a few words about yourself, then send again.";

export const RECEIVED =
  "Your application was sent. If you applied for this job before with the same email address, your first application is kept.";

/** What the signed-out page shows. */
export interface PublicOpening {
  title: string;
  description: string | null;
  companyName: string;
  privacyEmail: string;
  privacyUrl: string;
  /** False while there is no room for another CV. */
  cvOpen: boolean;
}

const NO_NUMBERS = "Leave out phone, account and ID numbers here.";
const PLAIN = /^[^\u0000-\u001f\u007f-\u009f<>]*$/;
const WEB = /(:\/\/|www\.)/i;
/** The database's own rule for an address (job_applicants_email_format). */
const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** The twin of private.has_personal_number: 10 digits, or a PEN number, once everything else is taken out. */
export function hasPersonalNumber(value: string): boolean {
  const bare = value
    .normalize("NFKC")
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[^\p{L}\p{N}]/gu, "");
  return /[0-9]{10}|PEN[0-9]{12}/i.test(bare);
}

const name = (label: string) =>
  z
    .string()
    .trim()
    .min(1, `Type your ${label}.`)
    .max(100, "Keep it to 100 characters.")
    .regex(PLAIN, "Use ordinary letters.")
    .refine((v) => !WEB.test(v), "Leave web addresses out of your name.")
    .refine((v) => !hasPersonalNumber(v), NO_NUMBERS);

export const applicationSchema = z
  .object({
    firstName: name("first name"),
    lastName: name("last name"),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .refine(
        (v) => v === "" || (v.length >= 6 && EMAIL.test(v) && z.email().safeParse(v).success),
        "Check the email address.",
      ),
    phone: z
      .string()
      .trim()
      .max(20)
      .regex(/^(|\+?[0-9][0-9 ()-]{5,18}[0-9])$/, "Type a phone number, 7 digits or more."),
    message: z
      .string()
      .transform((v) => v.replace(/\r\n?/g, "\n").trim())
      .pipe(
        z
          .string()
          .max(2000, "Keep it to 2,000 characters.")
          .regex(/^[^\u0000-\u0009\u000b-\u001f\u007f-\u009f<>]*$/, "Leave out < and > signs.")
          .refine((v) => !hasPersonalNumber(v), NO_NUMBERS),
      ),
  })
  .refine((v) => v.email !== "" || v.phone !== "", {
    path: ["email"],
    message: "Add an email address or a phone number.",
  });

export type ApplicationResult =
  { ok: true; withoutCv?: boolean } | { ok: false; message: string; field?: string };
