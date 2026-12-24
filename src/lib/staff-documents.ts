import { z } from "zod";

import { MANAGER_ROLES, type ManagerRole } from "@/lib/roles";
import { WORKER_CATEGORIES, type WorkerCategory } from "@/lib/people";

/**
 * Staff documents (slice 2.1): names, limits and the shapes the database's reads answer in. Isomorphic.
 * Who opens what is the database's decision (migration 20270112100000); the lists here only choose which
 * buttons a screen shows.
 */

export const STAFF_DOCUMENTS_BUCKET = "staff-documents";

/** Reads the lists and adds ordinary papers. A restricted one: STAFF_DOCUMENT_KEEPERS. */
export const STAFF_DOCUMENT_MANAGERS = [
  "owner",
  "super_admin",
  "hr",
  "admin",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

/** Opens restricted papers, corrects a wrong upload and sets the types. */
export const STAFF_DOCUMENT_KEEPERS = [
  "owner",
  "super_admin",
  "hr",
] as const satisfies readonly ManagerRole[];

/**
 * May ask for a person's Documents list and open what is on it. Any manager can be somebody's line manager,
 * Finance too, so this is every manager; the database gives each only what they may see, often nothing.
 */
export const STAFF_DOCUMENT_READERS = MANAGER_ROLES;

export const MAX_DOCUMENT_REASON = 300;
export const DOCUMENTS_PAGE_SIZE = 50;

export const DOCUMENT_LISTS = ["missing", "expiring", "waiting"] as const;
export type DocumentList = (typeof DOCUMENT_LISTS)[number];
export const DOCUMENT_LIST_LABELS: Record<DocumentList, string> = {
  missing: "Missing",
  expiring: "Expiring",
  waiting: "To check",
};

export const WRONG_KINDS = ["wrong_person", "wrong_details", "wrong_file"] as const;
export type WrongKind = (typeof WRONG_KINDS)[number];
export const WRONG_KIND_LABELS: Record<WrongKind, string> = {
  wrong_person: "Wrong person",
  wrong_details: "Wrong type or dates",
  wrong_file: "Wrong file",
};

/** Who must have a type of paper. */
export const REQUIRED_OF = ["nobody", "everyone", "categories", "departments"] as const;
export type RequiredOf = (typeof REQUIRED_OF)[number];
export const REQUIRED_OF_LABELS: Record<RequiredOf, string> = {
  nobody: "Nobody has to",
  everyone: "Everyone",
  categories: "Some categories",
  departments: "Some departments",
};

/**
 * Who opens a type, as one choice on screen. "New types start as restricted" (plan 2.1). Each is more
 * open than the one before it.
 */
export const DOCUMENT_ACCESS = ["hr_only", "restricted", "ordinary", "team"] as const;
export type DocumentAccess = (typeof DOCUMENT_ACCESS)[number];
export const DOCUMENT_ACCESS_LABELS: Record<DocumentAccess, string> = {
  hr_only: "HR only",
  restricted: "Restricted",
  ordinary: "Ordinary",
  team: "Ordinary, and line managers",
};
export const DOCUMENT_ACCESS_HINTS: Record<DocumentAccess, string> = {
  hr_only:
    "Opened by the owner, super admins and HR. The person can't see it in the app, but it is in a copy of their own data if they ask for one.",
  restricted:
    "Opened by the owner, super admins, HR and the person. Admins and operations managers see that it is on file and when it expires.",
  ordinary: "Opened by the owner, super admins, HR, admins, operations managers and the person.",
  team: "As Ordinary, and each line manager for their own team.",
};

export function accessFlags(access: DocumentAccess): {
  restricted: boolean;
  hrOnly: boolean;
  managerReads: boolean;
} {
  return {
    restricted: access === "hr_only" || access === "restricted",
    hrOnly: access === "hr_only",
    managerReads: access === "team",
  };
}

export function accessOfType(type: {
  restricted: boolean;
  hrOnly: boolean;
  managerReads: boolean;
}): DocumentAccess {
  if (type.hrOnly) return "hr_only";
  if (type.restricted) return "restricted";
  return type.managerReads ? "team" : "ordinary";
}

/** Whether `to` lets somebody in whom `from` keeps out. */
export function opensToMore(from: DocumentAccess, to: DocumentAccess): boolean {
  return DOCUMENT_ACCESS.indexOf(to) > DOCUMENT_ACCESS.indexOf(from);
}

// ---------------------------------------------------------------------------
// What the database answers
// ---------------------------------------------------------------------------

const optional = <T extends z.ZodType>(schema: T) => schema.nullish().transform((v) => v ?? null);

export const personDocumentSchema = z.object({
  id: z.uuid(),
  type_id: z.uuid(),
  type: z.string(),
  restricted: z.boolean(),
  status: z.enum(["waiting", "active", "replaced", "rejected", "withdrawn"]),
  issued_on: optional(z.string()),
  expires_on: optional(z.string()),
  warn_days: z.number(),
  /** Whether this viewer may open the file. */
  opens: z.boolean(),
  source: optional(z.enum(["manager", "worker", "moved", "letter"])),
  created_at: optional(z.string()),
  reason: optional(z.string()),
  withdrawn_kind: optional(z.enum(WRONG_KINDS)),
  ended_at: optional(z.string()),
  ended_by: optional(z.string()),
  /** The viewer uploaded it, so somebody else checks it. */
  mine: z
    .boolean()
    .nullish()
    .transform((v) => v === true),
});
export type PersonDocument = z.output<typeof personDocumentSchema>;

export const personDocumentsSchema = z.object({
  /** The viewer's own record. */
  own: z.boolean(),
  documents: z.array(personDocumentSchema),
  types: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      restricted: z.boolean(),
      hr_only: z.boolean(),
      needs_expiry: z.boolean(),
    }),
  ),
  missing: z.array(z.object({ type_id: z.uuid(), type: z.string(), can_ask: z.boolean() })),
  requests: z.array(
    z.object({
      id: z.uuid(),
      type_id: z.uuid(),
      type: z.string(),
      asked_on: z.string(),
      can_cancel: z.boolean(),
    }),
  ),
});
export type PersonDocuments = z.output<typeof personDocumentsSchema>;
export type AddableType = PersonDocuments["types"][number];

export const staffDocumentsSchema = z.object({
  total: z.number(),
  people: z.number(),
  /** Restricted ones this viewer isn't told about by name. */
  not_named: z.number(),
  rows: z.array(
    z.object({
      id: optional(z.uuid()),
      worker_id: z.uuid(),
      name: z.string(),
      staff_id: optional(z.string()),
      type_id: z.uuid(),
      type: z.string(),
      expires_on: optional(z.string()),
      created_at: optional(z.string()),
      opens: z.boolean(),
      can_ask: z.boolean(),
      asked_on: optional(z.string()),
    }),
  ),
});
export type StaffDocuments = z.output<typeof staffDocumentsSchema>;
export type StaffDocumentRow = StaffDocuments["rows"][number];

export const myDocumentsSchema = z.object({
  worker_id: z.uuid(),
  asked: z.array(
    z.object({
      type_id: z.uuid(),
      type: z.string(),
      needs_expiry: z.boolean(),
      asked_on: optional(z.string()),
      waiting: z.boolean(),
    }),
  ),
  documents: z.array(
    z.object({
      id: z.uuid(),
      type_id: z.uuid(),
      type: z.string(),
      status: z.enum(["waiting", "active", "replaced", "rejected"]),
      issued_on: optional(z.string()),
      expires_on: optional(z.string()),
      warn_days: z.number(),
      created_at: z.string(),
      reason: optional(z.string()),
      ended_at: optional(z.string()),
    }),
  ),
});
export type MyDocuments = z.output<typeof myDocumentsSchema>;

export interface DocumentTypeView {
  /** The app's own "Signed letters" (slice 2.2a): nobody changes it or adds to it. */
  forLetters: boolean;
  id: string;
  name: string;
  access: DocumentAccess;
  needsExpiry: boolean;
  requiredOf: RequiredOf;
  categories: WorkerCategory[];
  departmentIds: string[];
  warnDays: number;
  archived: boolean;
}

export function isWorkerCategory(value: string): value is WorkerCategory {
  return (WORKER_CATEGORIES as readonly string[]).includes(value);
}
