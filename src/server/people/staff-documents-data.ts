import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { WorkerCategory } from "@/lib/people";
import {
  DOCUMENTS_PAGE_SIZE,
  accessOfType,
  myDocumentsSchema,
  personDocumentsSchema,
  staffDocumentsSchema,
  type DocumentList,
  type DocumentTypeView,
  type MyDocuments,
  type PersonDocuments,
  type RequiredOf,
  type StaffDocuments,
} from "@/lib/staff-documents";
import type { Database } from "@/types/db";

/**
 * Reads for staff documents (slice 2.1), always with the person's own client. The database decides what
 * each viewer is told: of a restricted paper an admin or an ops manager gets its type, that it is on
 * file and its expiry. No read here gives a file or where one is.
 */
type Client = SupabaseClient<Database>;

/** One person's papers, or null when this viewer has none to see (their role, or no such person). */
export async function loadPersonDocuments(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<PersonDocuments | null> {
  const { data, error } = await supabase.rpc("person_documents", {
    p_organisation_id: organisationId,
    p_worker_id: workerId,
  });
  if (error?.code === "MLSD2" || error?.code === "MLAR1" || error?.code === "42501") return null;
  if (error) throw new Error(`Could not read the person's documents (${error.code})`);
  return personDocumentsSchema.parse(data);
}

export interface StaffDocumentsFilter {
  departmentId?: string | null;
  category?: WorkerCategory | null;
  typeId?: string | null;
  page?: number;
  limit?: number;
  lira?: boolean;
}

export async function loadStaffDocuments(
  supabase: Client,
  organisationId: string,
  list: DocumentList,
  filter: StaffDocumentsFilter = {},
): Promise<StaffDocuments> {
  const limit = filter.limit ?? DOCUMENTS_PAGE_SIZE;
  const { data, error } = await supabase.rpc("staff_documents", {
    p_organisation_id: organisationId,
    p_list: list,
    p_department_id: filter.departmentId ?? undefined,
    p_category: filter.category ?? undefined,
    p_type_id: filter.typeId ?? undefined,
    p_limit: limit,
    p_offset: ((filter.page ?? 1) - 1) * limit,
    p_lira: filter.lira ?? false,
  });
  if (error) throw new Error(`Could not read the documents list (${error.code})`);
  return staffDocumentsSchema.parse(data);
}

/** For Home: uploads this manager may check, and papers near or past their date. */
export async function loadStaffDocumentCounts(
  supabase: Client,
  organisationId: string,
): Promise<{ waiting: number; expiring: number }> {
  const { data, error } = await supabase.rpc("staff_document_counts", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not count documents (${error.code})`);
  const counts = data as { waiting?: unknown; expiring?: unknown } | null;
  if (typeof counts?.waiting !== "number" || typeof counts.expiring !== "number") {
    throw new Error("Could not count documents (shape)");
  }
  return { waiting: counts.waiting, expiring: counts.expiring };
}

/** The signed-in person's own: what is asked for, and what is on file. Null while Documents is off. */
export async function loadMyDocuments(
  supabase: Client,
  organisationId: string,
): Promise<MyDocuments | null> {
  const { data, error } = await supabase.rpc("my_documents", { p_organisation_id: organisationId });
  if (error?.code === "MLAR1") return null;
  if (error) throw new Error(`Could not read your documents (${error.code})`);
  return myDocumentsSchema.parse(data);
}

/** The company's types, by name, archived ones last. */
export async function loadDocumentTypes(
  supabase: Client,
  organisationId: string,
): Promise<DocumentTypeView[]> {
  const { data, error } = await supabase
    .from("document_types")
    .select(
      "id, name, restricted, hr_only, manager_reads, needs_expiry, required_of, required_categories, required_department_ids, warn_days, status, for_letters",
    )
    .eq("organisation_id", organisationId)
    .order("status")
    .order("name")
    .limit(500);
  if (error) throw new Error(`Could not read document types (${error.code})`);
  return (data ?? []).map((t) => ({
    forLetters: t.for_letters,
    id: t.id,
    name: t.name,
    access: accessOfType({
      restricted: t.restricted,
      hrOnly: t.hr_only,
      managerReads: t.manager_reads,
    }),
    needsExpiry: t.needs_expiry,
    requiredOf: t.required_of as RequiredOf,
    categories: t.required_categories,
    departmentIds: t.required_department_ids,
    warnDays: t.warn_days,
    archived: t.status === "archived",
  }));
}
