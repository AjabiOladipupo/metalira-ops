import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { hasAnyPack } from "@/lib/access";
import {
  NO_COUNTS,
  TRAINING_PAGE_SIZE,
  type Assignment,
  type AssignmentStatus,
  type Course,
  type CourseCounts,
} from "@/lib/training";
import { getPageSession } from "@/server/identity/session";
import { readAllById } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

type Client = SupabaseClient<Database>;

export interface Person {
  id: string;
  name: string;
  staffId: string;
}

const COURSE = "id, name, description, link, certificate_type_id, valid_months, status" as const;
const ASSIGNMENT =
  "id, course_id, worker_id, status, due_on, note, sent_back_reason, completed_on, cancel_reason" as const;

function course(row: {
  id: string;
  name: string;
  description: string | null;
  link: string | null;
  certificate_type_id: string | null;
  valid_months: number | null;
  status: string;
}): Course {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    link: row.link,
    certificateTypeId: row.certificate_type_id,
    validMonths: row.valid_months,
    status: row.status as Course["status"],
  };
}

function assignment(row: {
  id: string;
  course_id: string;
  worker_id: string;
  status: string;
  due_on: string | null;
  note: string | null;
  sent_back_reason: string | null;
  completed_on: string | null;
  cancel_reason: string | null;
}): Assignment {
  return {
    id: row.id,
    courseId: row.course_id,
    workerId: row.worker_id,
    status: row.status as AssignmentStatus,
    dueOn: row.due_on,
    note: row.note,
    sentBackReason: row.sent_back_reason,
    completedOn: row.completed_on,
    cancelReason: row.cancel_reason,
  };
}

function fail(error: { code: string } | null): void {
  if (error) throw new Error(`Could not read training (${error.code})`);
}

export async function loadCourses(supabase: Client, organisationId: string): Promise<Course[]> {
  const { data, error } = await supabase
    .from("training_courses")
    .select(COURSE)
    .eq("organisation_id", organisationId)
    .order("name")
    .limit(1000);
  fail(error);
  return (data ?? []).map(course);
}

export async function loadCourse(
  supabase: Client,
  organisationId: string,
  id: string,
): Promise<Course | null> {
  const { data, error } = await supabase
    .from("training_courses")
    .select(COURSE)
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .maybeSingle();
  fail(error);
  return data ? course(data) : null;
}

export async function loadCounts(
  supabase: Client,
  organisationId: string,
): Promise<Map<string, CourseCounts>> {
  const { data, error } = await supabase.rpc("training_counts", {
    p_organisation_id: organisationId,
  });
  fail(error);
  return new Map((data ?? []).map((r) => [r.course_id, r]));
}

export const countsOf = (counts: Map<string, CourseCounts>, id: string) =>
  counts.get(id) ?? NO_COUNTS;

/** Whether this viewer keeps courses, as against giving them to their own team. */
export const keepsCourses = (access: Parameters<typeof hasAnyPack>[0]) =>
  hasAnyPack(access, ["owner", "hr"]);

/** The record a line manager is linked to, to leave out of their team's lists. */
export const ownRecordToLeaveOut = async (keeps: boolean) =>
  keeps ? null : ((await getPageSession())?.active?.linkedWorkerId ?? null);

/** The people one may give a course to: everyone for a keeper, else one's own team. */
export async function loadPeople(
  supabase: Client,
  organisationId: string,
  everyone: boolean,
): Promise<Person[]> {
  if (!everyone) {
    const { data, error } = await supabase.rpc("my_reportees", {
      p_organisation_id: organisationId,
    });
    fail(error);
    return (data ?? [])
      .filter((w) => w.status !== "ended")
      .map((w) => ({ id: w.id, name: `${w.first_name} ${w.last_name}`, staffId: w.staff_id }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  const { data, error } = await readAllById(() =>
    supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id")
      .eq("organisation_id", organisationId)
      .neq("status", "ended"),
  );
  fail(error);
  return data
    .map((w) => ({ id: w.id, name: `${w.first_name} ${w.last_name}`, staffId: w.staff_id }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** One page of a course's assignments, or of everything waiting to be confirmed (`courseId` null). */
export async function loadAssignments(
  supabase: Client,
  organisationId: string,
  filter: {
    courseId: string | null;
    status: AssignmentStatus | null;
    page: number;
    /** A line manager's own record, which is on My training and not in their team's list. */
    except?: string | null;
  },
): Promise<{ rows: Assignment[]; total: number }> {
  let query = supabase
    .from("training_assignments")
    .select(ASSIGNMENT, { count: "exact" })
    .eq("organisation_id", organisationId);
  if (filter.courseId) query = query.eq("course_id", filter.courseId);
  if (filter.status) query = query.eq("status", filter.status);
  if (filter.except) query = query.neq("worker_id", filter.except);
  const from = (filter.page - 1) * TRAINING_PAGE_SIZE;
  const { data, error, count } = await query
    .order("assigned_at", { ascending: false })
    .order("id")
    .range(from, from + TRAINING_PAGE_SIZE - 1);
  // A page past the end is an empty one, not a failure.
  if (error?.code === "PGRST103") return { rows: [], total: 0 };
  fail(error);
  return { rows: (data ?? []).map(assignment), total: count ?? 0 };
}

export interface MyCourse extends Assignment {
  name: string;
  description: string | null;
  link: string | null;
}

/** One's own courses, open ones first by due date. Null: the company has Training off. */
export async function loadMyTraining(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<MyCourse[] | null> {
  const org = await supabase
    .from("organisations")
    .select("people_enabled, training_enabled")
    .eq("id", organisationId)
    .maybeSingle();
  if (!org.data?.people_enabled || !org.data.training_enabled) return null;
  const { data, error } = await supabase
    .from("training_assignments")
    .select(`${ASSIGNMENT}, training_courses(name, description, link)`)
    .eq("organisation_id", organisationId)
    .eq("worker_id", workerId)
    .neq("status", "cancelled")
    .order("assigned_at", { ascending: false })
    .limit(200);
  fail(error);
  const open = (a: MyCourse) => (a.status === "completed" ? 1 : 0);
  return (data ?? [])
    .map((r) => ({
      ...assignment(r),
      name: r.training_courses?.name ?? "A course",
      description: r.training_courses?.description ?? null,
      link: r.training_courses?.link ?? null,
    }))
    .sort((a, b) => open(a) - open(b) || (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999"));
}
