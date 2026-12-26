import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { noCounts, type Applicant, type Opening, type Stage, type StageCounts } from "@/lib/hiring";
import { readAllById } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

/** Slice 5.4a: what the hiring pages read, all under the caller's own access. */
type Client = SupabaseClient<Database>;

export const APPLICANT_PAGE_SIZE = 50;

const OPENING =
  "id, title, description, department_id, site_id, positions, status, public_code, privacy_email, privacy_url" as const;
const APPLICANT =
  "id, opening_id, first_name, last_name, email, phone, summary, stage, decided_at, hold_reason, cv_file_name, source, created_at" as const;

function fail(error: { code: string } | null): void {
  if (error) throw new Error(`Could not read hiring (${error.code})`);
}

function opening(row: {
  id: string;
  title: string;
  description: string | null;
  department_id: string | null;
  site_id: string | null;
  positions: number;
  status: string;
  public_code: string | null;
  privacy_email: string | null;
  privacy_url: string | null;
}): Opening {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    departmentId: row.department_id,
    siteId: row.site_id,
    positions: row.positions,
    status: row.status as Opening["status"],
    publicCode: row.public_code,
    privacyEmail: row.privacy_email,
    privacyUrl: row.privacy_url,
  };
}

function applicant(row: {
  id: string;
  opening_id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  summary: string | null;
  stage: string;
  decided_at: string | null;
  hold_reason: string | null;
  cv_file_name: string | null;
  source: string;
  created_at: string;
}): Applicant {
  return {
    id: row.id,
    openingId: row.opening_id,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    phone: row.phone,
    summary: row.summary,
    stage: row.stage as Stage,
    decidedAt: row.decided_at,
    holdReason: row.hold_reason,
    cvFileName: row.cv_file_name,
    fromPage: row.source === "public",
    createdAt: row.created_at,
  };
}

/** Newest first, open ones before closed. */
export async function loadOpenings(supabase: Client, organisationId: string): Promise<Opening[]> {
  const { data, error } = await supabase
    .from("job_openings")
    .select(OPENING)
    .eq("organisation_id", organisationId)
    .order("status", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(500);
  fail(error);
  // "open" sorts after "closed".
  return (data ?? []).map(opening);
}

export async function loadOpening(
  supabase: Client,
  organisationId: string,
  id: string,
): Promise<Opening | null> {
  const { data, error } = await supabase
    .from("job_openings")
    .select(OPENING)
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .maybeSingle();
  fail(error);
  return data ? opening(data) : null;
}

/** How many at each stage, for each opening (or just the one). */
export async function loadStageCounts(
  supabase: Client,
  organisationId: string,
  openingId?: string,
): Promise<Map<string, StageCounts>> {
  const { data, error } = await readAllById(() => {
    const query = supabase
      .from("job_applicants")
      .select("id, opening_id, stage")
      .eq("organisation_id", organisationId);
    return openingId ? query.eq("opening_id", openingId) : query;
  });
  fail(error);
  const out = new Map<string, StageCounts>();
  for (const row of data) {
    const counts = out.get(row.opening_id) ?? noCounts();
    counts[row.stage as Stage] += 1;
    out.set(row.opening_id, counts);
  }
  return out;
}

export async function loadApplicants(
  supabase: Client,
  organisationId: string,
  filter: { openingId: string; stage: Stage | null; page: number },
): Promise<{ rows: Applicant[]; total: number }> {
  let query = supabase
    .from("job_applicants")
    .select(APPLICANT, { count: "exact" })
    .eq("organisation_id", organisationId)
    .eq("opening_id", filter.openingId);
  if (filter.stage) query = query.eq("stage", filter.stage);
  const from = (filter.page - 1) * APPLICANT_PAGE_SIZE;
  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .order("id")
    .range(from, from + APPLICANT_PAGE_SIZE - 1);
  if (error?.code === "PGRST103") return { rows: [], total: 0 };
  fail(error);
  return { rows: (data ?? []).map(applicant), total: count ?? 0 };
}

export async function loadApplicant(
  supabase: Client,
  organisationId: string,
  id: string,
): Promise<Applicant | null> {
  const { data, error } = await supabase
    .from("job_applicants")
    .select(APPLICANT)
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .maybeSingle();
  fail(error);
  return data ? applicant(data) : null;
}

export async function loadApplicantNotes(
  supabase: Client,
  organisationId: string,
  applicantId: string,
): Promise<{ id: string; body: string; createdAt: string }[]> {
  const { data, error } = await supabase
    .from("job_applicant_notes")
    .select("id, body, created_at")
    .eq("organisation_id", organisationId)
    .eq("applicant_id", applicantId)
    .order("created_at")
    .order("id")
    .limit(200);
  fail(error);
  return (data ?? []).map((n) => ({ id: n.id, body: n.body, createdAt: n.created_at }));
}

/** The latest job offer to their address since they applied, if the company sends offers. */
export async function loadOfferFor(
  supabase: Client,
  organisationId: string,
  found: Pick<Applicant, "email" | "createdAt">,
): Promise<{ id: string; status: string } | null> {
  if (!found.email) return null;
  const { data, error } = await supabase
    .from("job_offers")
    .select("id, status")
    .eq("organisation_id", organisationId)
    .eq("email", found.email)
    .gte("sent_at", found.createdAt)
    .order("sent_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  fail(error);
  return data;
}

/** Departments and places to say where the job is. */
export async function loadOpeningChoices(supabase: Client, organisationId: string) {
  const [departments, sites] = await Promise.all([
    supabase
      .from("departments")
      .select("id, name")
      .eq("organisation_id", organisationId)
      .order("name"),
    supabase.from("sites").select("id, name").eq("organisation_id", organisationId).order("name"),
  ]);
  fail(departments.error);
  fail(sites.error);
  return { departments: departments.data ?? [], sites: sites.data ?? [] };
}

/** What an applicant's page passes to "Send a job offer". Null when the viewer can't read them. */
export async function loadOfferPrefill(
  supabase: Client,
  organisationId: string,
  applicantId: string | undefined,
): Promise<{ firstName: string; lastName: string; email: string; jobTitle: string } | null> {
  if (!applicantId || !z.uuid().safeParse(applicantId).success) return null;
  const found = await loadApplicant(supabase, organisationId, applicantId);
  if (!found?.email) return null;
  const job = await loadOpening(supabase, organisationId, found.openingId);
  return {
    firstName: found.firstName,
    lastName: found.lastName,
    email: found.email,
    jobTitle: job?.title ?? "",
  };
}
