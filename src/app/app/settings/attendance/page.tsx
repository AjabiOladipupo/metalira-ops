import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { personHref } from "@/lib/person-tabs";
import { hasAnyPack } from "@/lib/access";
import {
  ATTENDANCE_LABELS,
  attendanceAhead,
  attendanceEnd,
  attendanceOn,
  type AttendanceScope,
  type AttendanceVersion,
} from "@/lib/attendance-groups";
import { addDays, formatDate } from "@/lib/dates";
import { departmentPaths, inTreeOrder, pathLabel } from "@/lib/departments";
import { WORKER_CATEGORY_OPTIONS } from "@/lib/people";
import { getActiveCompany } from "@/server/identity/company-data";
import { pageSay } from "@/server/identity/company-words";
import {
  ATTENDANCE_WRITERS,
  loadAttendanceOff,
  loadAttendanceVersions,
} from "@/server/people/attendance";
import { peoplePageContext, type PeoplePageContext } from "@/server/people/page-context";
import { loadDepartments } from "@/server/people/people-data";

import { RouteGate } from "../../_shell/slots";
import { AttendanceForm } from "./attendance-form";

export const metadata: Metadata = { title: "Who clocks in" };

interface Group {
  target: string;
  name: string;
}

/** The current setting, what is planned, the history, and for the owner and HR the form. */
function GroupRow({
  scope,
  group,
  versions,
  today,
  canEdit,
}: {
  scope: AttendanceScope;
  group: Group;
  versions: readonly AttendanceVersion[];
  today: string;
  canEdit: boolean;
}) {
  const now = attendanceOn(versions, today);
  const ahead = attendanceAhead(versions, today);
  const value = now?.attendance ?? "follow";
  return (
    <li
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4"
      data-testid="attendance-group"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="min-w-0 text-sm font-semibold break-words">{group.name}</span>
        {value === "follow" ? (
          <span className="text-sm text-fg-muted">{ATTENDANCE_LABELS.follow}</span>
        ) : (
          <Status tone={value === "off" ? "pending" : "done"}>{ATTENDANCE_LABELS[value]}</Status>
        )}
      </div>
      {ahead.map((v) => (
        <p key={v.id} className="m-0 text-sm">
          From {formatDate(v.effectiveFrom)}: {ATTENDANCE_LABELS[v.attendance].toLowerCase()}
        </p>
      ))}
      {versions.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-fg-muted">History · {versions.length}</summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0 text-[13px] text-fg-muted">
            {versions.map((v) => {
              const end = attendanceEnd(versions, v, addDays);
              return (
                <li key={v.id}>
                  {ATTENDANCE_LABELS[v.attendance]} from {formatDate(v.effectiveFrom)}
                  {end.never ? " (replaced)" : end.to ? ` to ${formatDate(end.to)}` : ""}.{" "}
                  {v.byName ?? "A manager"}, {formatDate(v.createdAt.slice(0, 10))}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
      {canEdit ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Change</summary>
          <div className="mt-3">
            <AttendanceForm
              key={versions[0]?.id ?? "none"}
              scope={scope}
              target={group.target}
              name={group.name}
              today={today}
              lastDay={addDays(today, 365)}
              initial={value === "off" ? "off" : "on"}
              canFollow={value !== "follow" || ahead.length > 0}
            />
          </div>
        </details>
      ) : null}
    </li>
  );
}

function GroupList({
  id,
  title,
  description,
  scope,
  groups,
  versions,
  today,
  canEdit,
  empty,
}: {
  id: string;
  title: string;
  description: string;
  scope: AttendanceScope;
  groups: readonly Group[];
  versions: readonly AttendanceVersion[];
  today: string;
  canEdit: boolean;
  empty: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={id} className="m-0 type-h3">
          {title}
        </h2>
        <p className="m-0 text-sm text-fg-muted">{description}</p>
      </div>
      {groups.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">{empty}</p>
      ) : (
        <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 lg:grid-cols-2">
          {groups.map((g) => (
            <GroupRow
              key={g.target}
              scope={scope}
              group={g}
              versions={versions.filter((v) => v.scope === scope && v.target === g.target)}
              today={today}
              canEdit={canEdit}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Who doesn't clock in today, by name, whatever says so. */
async function OffToday({ ctx }: { ctx: PeoplePageContext }) {
  const off = await loadAttendanceOff(ctx.supabase, ctx.organisationId, ctx.today, ctx.today);
  const ids = off.map((o) => o.workerId);
  const SHOWN = 100;
  const { data } =
    ids.length === 0
      ? { data: [] }
      : await ctx.supabase
          .from("workers")
          .select("id, first_name, last_name, staff_id, status")
          .eq("organisation_id", ctx.organisationId)
          .neq("status", "ended")
          .in("id", ids.slice(0, SHOWN))
          .order("last_name");
  const people = data ?? [];
  return (
    <section aria-labelledby="off-today" className="flex min-w-0 flex-col gap-2">
      <h2 id="off-today" className="m-0 type-h3">
        Not clocking in today
      </h2>
      {people.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="attendance-off-today">
          Everyone clocks in.
        </p>
      ) : (
        <ul
          className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-sm"
          data-testid="attendance-off-today"
        >
          {people.map((p) => (
            <li key={p.id}>
              <Link href={personHref(p.id, "attendance")}>
                {p.first_name} {p.last_name}
              </Link>{" "}
              <span className="text-fg-muted">{p.staff_id}</span>
            </li>
          ))}
          {ids.length > SHOWN ? (
            <li className="text-fg-muted">and {ids.length - SHOWN} more</li>
          ) : null}
        </ul>
      )}
    </section>
  );
}

/**
 * Settings > Who clocks in (slice 12.9): clocking in on or off for a department, a staff category
 * or an office, from a date. One person's own setting is on their page and wins over all of these.
 * The owner and HR change it; admins and operations managers read it.
 */
async function AttendanceSettings() {
  const ctx = await peoplePageContext();
  const [say, versions, departments, offices, company] = await Promise.all([
    pageSay(),
    loadAttendanceVersions(ctx.supabase, ctx.organisationId, "groups"),
    loadDepartments(ctx.supabase, ctx.organisationId),
    ctx.supabase
      .from("sites")
      .select("id, name")
      .eq("organisation_id", ctx.organisationId)
      .eq("kind", "office")
      .eq("status", "active")
      .order("name"),
    getActiveCompany(),
  ]);
  if (offices.error) throw new Error(`Could not read the offices (${offices.error.code})`);
  const canEdit = hasAnyPack(ctx.access, ATTENDANCE_WRITERS);
  const paths = departmentPaths(departments);
  const shared = { versions, today: ctx.today, canEdit };
  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Who clocks in"
        description="Everyone clocks in unless you say otherwise here. People who don't clock in have no shifts or hours, and their monthly salary is paid in full."
      />
      {company && !company.modules.shifts ? (
        <p className="m-0 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm">
          Shifts is switched off for the company, so nobody clocks in. These settings apply once it
          is on.
        </p>
      ) : null}
      <p className="m-0 text-sm text-fg-muted">
        {say(
          "A person's own setting, on their page, comes first. Then their {staff|adj} category, then their department (the nearest one above it when it has no setting), then their {office}. People paid by the day or hour always clock in.",
        )}
      </p>
      <OffToday ctx={ctx} />
      <GroupList
        id="attendance-departments"
        title="Departments"
        description="Counts for the departments under it too, unless they have their own setting."
        scope="department"
        groups={inTreeOrder(departments).map((d) => ({
          target: d.id,
          name: pathLabel(paths.get(d.id) ?? [d]),
        }))}
        empty={
          <>
            No departments yet. <Link href="/app/settings/departments">Add departments</Link>
          </>
        }
        {...shared}
      />
      <GroupList
        id="attendance-categories"
        title={say("{Staff|adj} categories")}
        description="The category on each person's record."
        scope="category"
        groups={WORKER_CATEGORY_OPTIONS.map((o) => ({ target: o.value, name: o.label }))}
        empty=""
        {...shared}
      />
      <GroupList
        id="attendance-offices"
        title={say("{Offices}")}
        description={say("People mapped to the {office}.")}
        scope="site"
        groups={(offices.data ?? []).map((s) => ({ target: s.id, name: s.name }))}
        empty={say("No {offices} yet. Add them in Settings > {Offices}.")}
        {...shared}
      />
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/attendance">
      <AttendanceSettings />
    </RouteGate>
  );
}
