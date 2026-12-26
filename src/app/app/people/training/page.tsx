import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { canSeeArea } from "@/lib/access";
import { countWords } from "@/lib/training";
import { peoplePageContext } from "@/server/people/page-context";
import {
  countsOf,
  keepsCourses,
  loadAssignments,
  loadCounts,
  loadCourses,
  loadPeople,
} from "@/server/people/training-data";

import { ownRecordToLeaveOut } from "./own-record";

import { RouteGate } from "../../_shell/slots";
import { toRows } from "./rows";
import { AssignmentList, CourseForm } from "./training-forms";

export const metadata: Metadata = { title: "Training" };

/** People > Training (slice 5.2): the company's courses, who was given each and who finished. */
async function Training() {
  const ctx = await peoplePageContext();
  const keeps = keepsCourses(ctx.access);
  const except = await ownRecordToLeaveOut(keeps);
  const [courses, counts, waiting, types] = await Promise.all([
    loadCourses(ctx.supabase, ctx.organisationId),
    loadCounts(ctx.supabase, ctx.organisationId),
    loadAssignments(ctx.supabase, ctx.organisationId, {
      courseId: null,
      status: "waiting",
      page: 1,
      except,
    }),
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
  const people =
    waiting.rows.length > 0 ? await loadPeople(ctx.supabase, ctx.organisationId, keeps) : [];
  const names = new Map(people.map((p) => [p.id, p.name]));
  const form = keeps ? <CourseForm certificateTypes={types?.data ?? []} /> : null;
  return (
    <>
      <PageHeader
        back={
          canSeeArea(ctx.access, "people") ? { href: "/app/people", label: "People" } : undefined
        }
        eyebrow="People"
        title="Training"
        description={
          keeps
            ? "Your company's courses, who was given each and who finished."
            : "Courses you can give your team, and who finished."
        }
      />
      {waiting.rows.length > 0 ? (
        <section aria-labelledby="waiting" className="flex max-w-2xl flex-col gap-3">
          <h2 id="waiting" className="m-0 text-lg font-bold">
            {waiting.total} waiting to be confirmed
          </h2>
          <AssignmentList
            rows={toRows(
              waiting.rows,
              names,
              ctx.today,
              new Map(courses.map((c) => [c.id, c.name])),
            )}
          />
        </section>
      ) : null}
      {courses.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="all-covered" size="empty" decorative />}
          message={
            keeps
              ? "No courses yet. Add the first, such as fire safety or till handling."
              : "No courses yet. HR adds them."
          }
          noAction="The form to add one is below for owners and HR."
          help="training"
        />
      ) : (
        <ul className="m-0 flex max-w-2xl list-none flex-col gap-2 p-0" data-testid="courses">
          {courses.map((c) => (
            <li key={c.id}>
              <Link
                href={`/app/people/training/${c.id}`}
                className="flex flex-col gap-0.5 rounded-lg border border-line p-3 text-foreground no-underline hover:bg-surface"
              >
                <span className="font-semibold">
                  {c.name}
                  {c.status === "archived" ? " (not in use)" : ""}
                </span>
                <span className="text-sm text-fg-muted tabular-nums">
                  {countWords(countsOf(counts, c.id))}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {form ? (
        <section aria-labelledby="new-course" className="flex flex-col gap-3">
          <h2 id="new-course" className="m-0 text-lg font-bold">
            Add a course
          </h2>
          {form}
        </section>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/people/training">
      <div className="flex flex-col gap-6">
        <Training />
      </div>
    </RouteGate>
  );
}
