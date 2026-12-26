import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Button } from "@/components/ui/button";
import { pageWindow, parsePage } from "@/lib/pagination";
import { ASSIGNMENT_STATUSES, countWords, STATUS_WORDS, TRAINING_PAGE_SIZE } from "@/lib/training";
import { peoplePageContext } from "@/server/people/page-context";
import {
  countsOf,
  keepsCourses,
  loadAssignments,
  loadCounts,
  loadCourse,
  loadPeople,
} from "@/server/people/training-data";

import { ownRecordToLeaveOut } from "../own-record";

import { RouteGate } from "../../../_shell/slots";
import { toRows } from "../rows";
import { AssignForm, AssignmentList, CourseForm, CourseStatusButton } from "../training-forms";

export const metadata: Metadata = { title: "Course" };

const PATH = "/app/people/training";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

async function CoursePage({ params, searchParams }: PageProps<"/app/people/training/[id]">) {
  const [{ id }, query, ctx] = await Promise.all([params, searchParams, peoplePageContext()]);
  const course = UUID.test(id) ? await loadCourse(ctx.supabase, ctx.organisationId, id) : null;
  if (!course) notFound();
  const keeps = keepsCourses(ctx.access);
  const status = ASSIGNMENT_STATUSES.find((s) => s === first(query.list)) ?? null;
  const page = parsePage(first(query.page));
  const except = await ownRecordToLeaveOut(keeps);
  const [counts, list, people, groups, types] = await Promise.all([
    loadCounts(ctx.supabase, ctx.organisationId),
    loadAssignments(ctx.supabase, ctx.organisationId, {
      courseId: course.id,
      status,
      page,
      except,
    }),
    loadPeople(ctx.supabase, ctx.organisationId, keeps),
    keeps
      ? ctx.supabase
          .from("people_groups")
          .select("id, name")
          .eq("organisation_id", ctx.organisationId)
          .order("name")
      : null,
    keeps
      ? ctx.supabase
          .from("certificate_types")
          .select("id, name")
          .eq("organisation_id", ctx.organisationId)
          .eq("status", "active")
          .eq("needs_number", false)
          .eq("needs_file", false)
          .order("name")
      : null,
  ]);
  const names = new Map(people.map((p) => [p.id, p.name]));
  const hrefFor = (s: string | null, p = 1) => {
    const q = new URLSearchParams();
    if (s) q.set("list", s);
    if (p > 1) q.set("page", String(p));
    return `${PATH}/${course.id}${q.size ? `?${q}` : ""}`;
  };
  const pages = pageWindow(list.total, page, TRAINING_PAGE_SIZE as 50);
  return (
    <>
      <PageHeader
        back={{ href: PATH, label: "Training" }}
        eyebrow="Training"
        title={course.name}
        description={countWords(countsOf(counts, course.id))}
      />
      {course.description ? <p className="m-0 max-w-2xl">{course.description}</p> : null}
      {course.link ? (
        <p className="m-0">
          <a href={course.link} target="_blank" rel="noopener noreferrer">
            Open the course page
          </a>
        </p>
      ) : null}
      {course.status === "active" && people.length > 0 ? (
        <section aria-labelledby="give" className="flex flex-col gap-3">
          <h2 id="give" className="m-0 text-lg font-bold">
            Give this course
          </h2>
          <AssignForm
            courseId={course.id}
            people={people}
            groups={groups?.data ?? []}
            everyone={keeps}
          />
        </section>
      ) : null}
      <section aria-labelledby="who" className="flex max-w-2xl flex-col gap-3">
        <h2 id="who" className="m-0 text-lg font-bold">
          Who has it
        </h2>
        <nav aria-label="Which ones" className="flex flex-wrap gap-2">
          {[null, ...ASSIGNMENT_STATUSES].map((s) => (
            <Button
              key={s ?? "all"}
              asChild
              variant={s === status ? "default" : "outline"}
              className="h-11 rounded-lg"
            >
              <Link href={hrefFor(s)} aria-current={s === status ? "page" : undefined}>
                {s ? STATUS_WORDS[s] : "All"}
              </Link>
            </Button>
          ))}
        </nav>
        {list.rows.length === 0 ? (
          <p className="m-0 text-fg-muted">Nobody here.</p>
        ) : (
          <AssignmentList rows={toRows(list.rows, names, ctx.today)} />
        )}
        <Pagination label="Assignments" pages={pages} hrefFor={(n) => hrefFor(status, n)} />
      </section>
      {keeps ? (
        <section aria-labelledby="change" className="flex flex-col gap-3">
          <h2 id="change" className="m-0 text-lg font-bold">
            Change the course
          </h2>
          <CourseForm course={course} certificateTypes={types?.data ?? []} />
          <CourseStatusButton course={course} />
        </section>
      ) : null}
    </>
  );
}

export default function Page(props: PageProps<"/app/people/training/[id]">) {
  return (
    <RouteGate href="/app/people/training/[id]">
      <div className="flex flex-col gap-6">
        <CoursePage {...props} />
      </div>
    </RouteGate>
  );
}
