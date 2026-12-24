import type { Say } from "@/lib/words";
import { pageSay } from "@/server/identity/company-words";
import Link from "next/link";

import { DataTable, type Column } from "@/components/data-table";
import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { PeopleFiltersForm } from "@/components/people-filters-form";
import { RowCheckbox, RowSelection, SelectAllCheckbox } from "@/components/row-selection";
import { Status } from "@/components/status";
import { WorkerAvatar } from "@/components/worker-avatar";
import { departmentOptionsOf } from "@/lib/departments";
import { DEFAULT_PAGE_SIZE, pageWindow } from "@/lib/pagination";
import {
  isFiltered,
  matchesPeopleFilters,
  peopleFilterParams,
  type PeopleFilters,
} from "@/lib/people-filters";
import type { PeopleFilterOptions } from "@/server/people/people-data";
import type { ScopedPerson } from "@/server/people/people-scope";
import type { PeoplePhotos } from "@/server/people/profile-photos";
import type { TeamMember } from "@/server/people/team";

import { DepartmentCell } from "./department-cell";
import { NotSet, plural } from "./display";
import { OrgChartLink } from "./people-actions";
import { PeopleBulkActions } from "./people-bulk-actions";
import { PeopleSearch } from "./people-search";

/** The line manager's empty state (owner decision, 21 Nov 2026). */
export const TEAM_EMPTY = "No one reports to you yet.";

function fullName(m: TeamMember): string {
  return `${m.firstName} ${m.lastName}`;
}

/** Name or staff ID, case-insensitive. */
export function matchesQuery(m: TeamMember, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fullName(m).toLowerCase().includes(q) || m.staffId.toLowerCase().includes(q);
}

/** A reportee as the list shows them: with their department's path, as the filters read it. */
type TeamRow = TeamMember & Pick<ScopedPerson, "departmentPath">;

const columns = (say: Say, photos: PeoplePhotos): Column<TeamRow>[] => [
  {
    key: "select",
    header: <SelectAllCheckbox label={say("Select all {employees} on this page")} />,
    className: "w-12 pr-0",
    cell: (m) => <RowCheckbox rowId={m.id} label={`Select ${fullName(m)}`} />,
  },
  {
    key: "employee",
    header: say("{Employee}"),
    cell: (m) => (
      <Link
        href={`/app/people/${m.id}`}
        className="flex items-center gap-3 text-foreground no-underline hover:underline"
      >
        <WorkerAvatar
          workerId={m.id}
          name={fullName(m)}
          photo={photos.workers.get(m.id)}
          size={32}
        />
        <span className="flex flex-col">
          <span className="font-semibold">{fullName(m)}</span>
          <span className="text-xs text-fg-muted">
            {m.jobTitle ? `${m.jobTitle} · ` : ""}
            {m.staffId}
          </span>
        </span>
      </Link>
    ),
  },
  // Slice 12.6: department and branch (site) side by side.
  {
    key: "department",
    header: "Department",
    cell: (m) => <DepartmentCell path={m.departmentPath} />,
  },
  {
    key: "site",
    header: say("{Site}"),
    cell: (m) => (m.siteNames.length ? m.siteNames.join(", ") : <NotSet />),
  },
  {
    key: "status",
    header: "Status",
    cell: (m) =>
      m.status === "active" ? (
        <Status tone="done">Active</Status>
      ) : (
        <Status tone="pending">Ended</Status>
      ),
  },
  {
    key: "phone",
    header: "Phone",
    cell: (m) => (m.phone ? <a href={`tel:${m.phone}`}>{m.phone}</a> : <NotSet />),
  },
  {
    key: "email",
    header: "Email",
    cell: (m) => (m.email ? <a href={`mailto:${m.email}`}>{m.email}</a> : <NotSet />),
  },
];

/**
 * The People list for a line manager (slice 4.0b): only their reportees, from
 * public.my_reportees, with safe columns. No add, import, invite or mapping: line managers
 * change nothing here, and every write action still refuses them. The filters (slice U.1) work
 * on those reportees only, and the only bulk action is Export, of their reportees.
 */
export async function TeamPeopleList({
  members,
  loadPhotos,
  people,
  options,
  filters,
  requestedPage,
  today,
}: {
  members: readonly TeamMember[];
  /** The profile pictures of the reportees on the page being shown, in one read. */
  loadPhotos: (workerIds: readonly string[]) => Promise<PeoplePhotos>;
  /** The same reportees, as the filters read them. */
  people: readonly ScopedPerson[];
  options: PeopleFilterOptions;
  filters: PeopleFilters;
  requestedPage: number;
  today: string;
}) {
  const say = await pageSay();
  const back = { href: "/app", label: "dashboard" };
  if (members.length === 0) {
    return (
      <>
        <PageHeader back={back} title="People" description="The people who report to you." />
        <EmptyState
          illustration={<Illustration name="import-people" decorative />}
          message={`${TEAM_EMPTY} Ask HR to set you as someone's line manager.`}
          noAction="Only HR sets line managers; the sentence says so."
        />
      </>
    );
  }

  const active = members.filter((m) => m.status === "active").length;
  const passing = new Map(
    people.filter((p) => matchesPeopleFilters(p, filters)).map((p) => [p.id, p.departmentPath]),
  );
  const rows: TeamRow[] = members.flatMap((m) => {
    const departmentPath = passing.get(m.id);
    return departmentPath ? [{ ...m, departmentPath }] : [];
  });
  const pages = pageWindow(rows.length, requestedPage, DEFAULT_PAGE_SIZE);
  const pageRows = rows.slice(pages.from, pages.to);
  const photos = await loadPhotos(pageRows.map((m) => m.id));
  const hrefFor = (page: number) => {
    const search = peopleFilterParams(filters);
    if (page > 1) search.set("page", String(page));
    const text = search.toString();
    return text ? `/app/people?${text}` : "/app/people";
  };
  const departments = departmentOptionsOf(people);

  return (
    <>
      <PageHeader
        back={back}
        eyebrow="Your team"
        title={`${plural(members.length, "person reports", "people report")} to you · ${active.toLocaleString("en-NG")} active`}
        description={say(
          "Only the people who report to you are listed. Open someone to see their {sites} or unlock their phone sign-in.",
        )}
        actions={<OrgChartLink />}
      />
      <section aria-label={say("{Employees}")} className="flex min-w-0 flex-col gap-3">
        <PeopleSearch query={filters.q} keep={Object.fromEntries(peopleFilterParams(filters))} />
        <PeopleFiltersForm
          say={say}
          filters={filters}
          options={options}
          departments={departments}
        />
        <p role="status" className="m-0 text-sm text-fg-muted empty:sr-only">
          {isFiltered(filters)
            ? `${plural(rows.length, say("{employee}"), say("{employees}"))} found`
            : ""}
        </p>
        <RowSelection
          key={hrefFor(pages.page)}
          rowIds={pageRows.map((m) => m.id)}
          matchingCount={rows.length}
          noun={{ one: say("{employee}"), many: say("{employees}") }}
        >
          <PeopleBulkActions
            canManage={false}
            filters={filters}
            lineManagers={[]}
            departments={[]}
            today={today}
          />
          <DataTable
            caption={say("{Employees}")}
            columns={columns(say, photos)}
            rows={pageRows}
            getRowId={(m) => m.id}
            empty={
              <p className="m-0 px-4 py-8 text-center text-sm text-fg-muted">
                {say("No {employees} match. ")}
                <Link href="/app/people">Show everyone</Link>
              </p>
            }
          />
        </RowSelection>
        {rows.length > 0 ? (
          <Pagination label={say("{Employee|adj} pages")} pages={pages} hrefFor={hrefFor} />
        ) : null}
      </section>
    </>
  );
}
