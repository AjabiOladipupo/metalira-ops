import type { Say } from "@/lib/words";
import { pageSay } from "@/server/identity/company-words";
import { loadExpenseState } from "@/server/people/expenses";
import { getStaffParts } from "@/server/identity/staff-parts";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";

import { billingOff, hasOnlyPacks, projectsOff } from "@/lib/access";
import { DataTable, type Column } from "@/components/data-table";
import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { AskLiraButton } from "@/components/lira/ask-lira-button";
import { PageHeader } from "@/components/page-header";
import { PageSizeSelect } from "@/components/page-size-select";
import { PeopleFiltersForm } from "@/components/people-filters-form";
import { Pagination } from "@/components/pagination";
import { RowCheckbox, RowSelection, SelectAllCheckbox } from "@/components/row-selection";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { loadPeoplePhotos, type PeoplePhotos } from "@/server/people/profile-photos";
import { WorkerAvatar } from "@/components/worker-avatar";
import { departmentOptions } from "@/lib/departments";
import { canAccessHref, findNavItem, navItemInWords } from "@/lib/nav";
import {
  DEFAULT_PAGE_SIZE,
  PAGE_SIZES,
  PEOPLE_PAGE_SIZE_COOKIE,
  pageWindow,
  parsePage,
  linkPageSize,
  parsePageSize,
  type PageSize,
} from "@/lib/pagination";
import { initials, notSetText, parseMissingPlace } from "@/lib/people";
import {
  isFiltered,
  parseGroupFilter,
  parseOwnFilters,
  parsePeopleFilters,
  peopleFilterParams,
  withOfferedGroup,
  withOfferedOwnFilters,
  type PeopleFilters,
} from "@/lib/people-filters";
import { canViewBankChanges, countPendingBankChanges } from "@/server/people/bank-changes";
import {
  loadBulkMappingTargets,
  loadMappingTargets,
  loadPeopleDirectory,
  loadWorkerFormOptions,
  type PeopleRow,
} from "@/server/people/people-data";
import { idCardsOn } from "@/server/people/id-cards";
import { peoplePageContext } from "@/server/people/page-context";
import { countProbationsToDecide } from "@/server/people/probation";
import { loadTeamPeople, teamFilterOptions } from "@/server/people/people-scope";

import { liraReadyForPage } from "../_shell/lira-ready";
import { RouteGate } from "../_shell/slots";
import { BankApprovalsLink } from "./_components/bank-approvals-link";
import { ProbationDueLink } from "./_components/probation-due-link";
import { DepartmentCell } from "./_components/department-cell";
import { DepartmentTiles } from "./_components/department-tiles";
import { NotSet, plural } from "./_components/display";
import { MappingPanel, type MappingWorker } from "./_components/mapping-panel";
import { hasAnyPack } from "@/lib/access";
import { REPORT_BUILDERS } from "@/server/reports/builder-access";
import { PeopleActions } from "./_components/people-actions";
import { PeopleBulkActions } from "./_components/people-bulk-actions";
import { PeopleSearch } from "./_components/people-search";
import { TeamPeopleList } from "./_components/team-people-list";

export const metadata: Metadata = { title: "People" };

const DASHBOARD = { href: "/app", label: "dashboard" };

function MappingStatus({ row, say }: { row: PeopleRow; say: Say }) {
  if (row.status === "ended") return <Status tone="pending">Ended</Status>;
  return row.missing.length === 0 ? (
    <Status tone="done">Mapped</Status>
  ) : (
    <Status tone="pending" className="font-semibold whitespace-normal">
      {notSetText(row.missing, say)}
    </Status>
  );
}

/** The row-select column (slice U.1): the header box ticks the page, each row has its own. */
const selectColumn = (say: Say): Column<PeopleRow> => ({
  key: "select",
  header: <SelectAllCheckbox label={say("Select all {employees} on this page")} />,
  className: "w-12 pr-0",
  cell: (row) => <RowCheckbox rowId={row.id} label={`Select ${row.name}`} />,
});

/**
 * The table columns. For people who can change mappings, the status opens the mapping panel for
 * that employee (`?map=<id>`, keeping the search and filters).
 */
function columns(
  mapHref: ((row: PeopleRow) => string) | null,
  showProjects: boolean,
  say: Say,
  photos: PeoplePhotos,
): Column<PeopleRow>[] {
  return [
    selectColumn(say),
    {
      key: "employee",
      header: say("{Employee}"),
      cell: (row) => (
        <Link
          href={`/app/people/${row.id}`}
          className="flex items-center gap-3 text-foreground no-underline hover:underline"
        >
          <WorkerAvatar
            workerId={row.id}
            name={row.name}
            photo={photos.workers.get(row.id)}
            size={32}
          />
          <span className="flex flex-col">
            <span className="font-semibold">{row.name}</span>
            <span className="text-xs text-fg-muted">
              {row.jobTitle ? `${row.jobTitle} · ` : ""}
              {row.staffId}
            </span>
          </span>
        </Link>
      ),
    },
    // Slice 12.6: department and branch (site) side by side, then the line manager.
    {
      key: "department",
      header: "Department",
      cell: (row) => <DepartmentCell path={row.departmentPath} />,
    },
    {
      key: "site",
      header: say("{Site}"),
      cell: (row) => (row.siteNames.length ? row.siteNames.join(", ") : <NotSet />),
    },
    { key: "manager", header: "Line manager", cell: (row) => row.lineManagerName ?? <NotSet /> },
    ...(showProjects
      ? [
          {
            key: "projects",
            header: "Projects",
            className: "min-w-40 whitespace-normal",
            cell: (row: PeopleRow) =>
              row.projectNames.length ? row.projectNames.join(", ") : <NotSet />,
          },
        ]
      : []),
    {
      key: "mapping",
      header: "Mapping",
      className: "min-w-40 whitespace-normal",
      cell: (row) =>
        mapHref && row.status === "active" ? (
          <Link
            href={mapHref(row)}
            scroll={false}
            className="relative -my-1 inline-flex min-h-11 items-center text-foreground no-underline hover:underline"
          >
            <MappingStatus row={row} say={say} />
            <span className="sr-only">, change mapping for {row.name}</span>
          </Link>
        ) : (
          <MappingStatus row={row} say={say} />
        ),
    },
  ];
}

function firstParam(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

interface PeopleParams {
  filters: PeopleFilters;
  map?: string;
  /** The panel's first empty box, so the link opens at it (slice 13.5). */
  set?: string;
  page?: number;
  size?: PageSize;
}

/**
 * /app/people with the given filters, leaving out blanks and page 1. `size` is written whenever
 * it is given: callers pass `linkPageSize(...)`, and the size picker passes its own size.
 */
function peopleHref(params: PeopleParams): string {
  const search = peopleFilterParams(params.filters);
  if (params.size) search.set("size", String(params.size));
  if (params.page && params.page > 1) search.set("page", String(params.page));
  if (params.map) search.set("map", params.map);
  if (params.map && params.set) search.set("set", params.set);
  const text = search.toString();
  return text ? `/app/people?${text}` : "/app/people";
}

/** The search params the search box keeps: every filter and a non-default page size. */
function keptParams(filters: PeopleFilters, size: PageSize | undefined): Record<string, string> {
  const kept: Record<string, string> = Object.fromEntries(peopleFilterParams(filters));
  if (size) kept.size = String(size);
  return kept;
}

function toMappingWorker(row: PeopleRow): MappingWorker {
  return {
    id: row.id,
    name: row.name,
    initials: initials(row),
    jobTitle: row.jobTitle,
    staffId: row.staffId,
    departmentId: row.departmentId,
    lineManager: row.lineManager,
    siteIds: row.siteIds,
    projectIds: row.projectIds,
    changesFrom: row.changesFrom,
  };
}

async function PeopleList({
  searchParams,
}: {
  searchParams: PageProps<"/app/people">["searchParams"];
}) {
  const say = await pageSay();
  const params = await searchParams;
  const asked: PeopleFilters = {
    ...parsePeopleFilters(params),
    own: parseOwnFilters(params),
    group: parseGroupFilter(params),
  };
  const mapId = firstParam(params.map).slice(0, 64);
  const mapAt = parseMissingPlace(firstParam(params.set));
  // Page size: the URL first (shareable links), then the choice remembered on this device.
  const urlSize = parsePageSize(firstParam(params.size));
  const size =
    urlSize ??
    parsePageSize((await cookies()).get(PEOPLE_PAGE_SIZE_COOKIE)?.value) ??
    DEFAULT_PAGE_SIZE;
  const sizeInLinks = linkPageSize(urlSize, size) ?? undefined;
  const requestedPage = parsePage(firstParam(params.page));
  const ctx = await peoplePageContext();
  // Slice 4.0b: a line manager sees only their reportees, from public.my_reportees (safe
  // columns only). They no longer read public.workers, so the directory below would be empty.
  // The filters (slice U.1) only ever narrow that list.
  if (hasOnlyPacks(ctx.access, ["line_manager"])) {
    const team = await loadTeamPeople(ctx.supabase, ctx.organisationId, true);
    const options = teamFilterOptions(team.people, team.own);
    return (
      <TeamPeopleList
        members={team.members}
        loadPhotos={(workerIds) =>
          loadPeoplePhotos(ctx.supabase, ctx.organisationId, { workerIds })
        }
        people={team.people}
        options={options}
        filters={withOfferedGroup(withOfferedOwnFilters(asked, options), options)}
        requestedPage={requestedPage}
        today={ctx.today}
      />
    );
  }
  const [directory, pendingBankChanges, bulkOptions, bulkTargets, probationsToDecide, cardsOn] =
    await Promise.all([
      loadPeopleDirectory(
        ctx.supabase,
        ctx.organisationId,
        ctx.today,
        { ...asked, selectedId: mapId || undefined },
        ctx.access,
      ),
      canViewBankChanges(ctx.access)
        ? countPendingBankChanges(ctx.supabase, ctx.organisationId)
        : Promise.resolve(0),
      ctx.canEdit ? loadWorkerFormOptions(ctx.supabase, ctx.organisationId) : Promise.resolve(null),
      ctx.canEdit
        ? loadBulkMappingTargets(ctx.supabase, ctx.organisationId)
        : Promise.resolve(null),
      // Slice L2.18: probations ending within 14 days or overdue (owner, admin and HR).
      canAccessHref(ctx.access, "/app/people/probation")
        ? countProbationsToDecide(ctx.supabase, ctx.organisationId, ctx.today)
        : Promise.resolve(0),
      // Slice ID.1: the button shows once the company uses cards.
      canAccessHref(ctx.access, "/app/people/id-cards")
        ? idCardsOn(ctx.supabase, ctx.organisationId)
        : Promise.resolve(false),
    ]);
  // Slice 2.5: from here on without a filter this person isn't offered, so no link carries it on.
  const filters = withOfferedGroup(
    withOfferedOwnFilters(asked, directory.filterOptions),
    directory.filterOptions,
  );
  const parts = await getStaffParts(ctx.organisationId);
  const expenses = await loadExpenseState(ctx.supabase, ctx.organisationId);
  const actions = (
    <>
      <BankApprovalsLink count={pendingBankChanges} />
      <ProbationDueLink count={probationsToDecide} />
      <PeopleActions
        canEdit={ctx.canEdit}
        canImport={ctx.canEditPay}
        canInvite={canAccessHref(ctx.access, "/app/people/invites")}
        canOnboard={canAccessHref(ctx.access, "/app/people/onboarding")}
        canDetails={canAccessHref(ctx.access, "/app/people/details")}
        canInviteManagers={canAccessHref(ctx.access, "/app/settings/team")}
        canGroups={canAccessHref(ctx.access, "/app/people/groups")}
        canReports={hasAnyPack(ctx.access, REPORT_BUILDERS)}
        canIdCards={cardsOn}
        canDocuments={parts.documents && canAccessHref(ctx.access, "/app/people/documents")}
        canLetters={parts.letters && canAccessHref(ctx.access, "/app/people/letters")}
        canHeadcount={parts.headcount && canAccessHref(ctx.access, "/app/people/headcount")}
        canEquipment={parts.equipment && canAccessHref(ctx.access, "/app/people/equipment")}
        canTraining={parts.training && canAccessHref(ctx.access, "/app/people/training")}
        canGoals={parts.goals && canAccessHref(ctx.access, "/app/people/goals")}
        canHiring={parts.hiring && canAccessHref(ctx.access, "/app/people/hiring")}
        canReviews={parts.reviews && canAccessHref(ctx.access, "/app/people/reviews")}
        canChecklists={parts.checklists && canAccessHref(ctx.access, "/app/people/checklists")}
        canExpenses={expenses?.enabled === true}
        canCertificates={canAccessHref(ctx.access, "/app/people/certificates")}
      />
    </>
  );

  if (directory.activeCount === 0 && directory.everyone.length === 0) {
    const item = navItemInWords(findNavItem("/app/people"), say);
    // Shown only where "Import a file" is not (owners, super admins and HR import); the other
    // people editors add people one by one, so the question is about one employee, not a file.
    const askLira =
      ctx.canEdit && !ctx.canEditPay && (await liraReadyForPage()) ? (
        <AskLiraButton
          label={say("Ask Lira to add {an employee}")}
          question={say(
            "Help me add {an employee}: tell me which details you need, then add them.",
          )}
        />
      ) : undefined;
    return (
      <>
        <PageHeader
          back={DASHBOARD}
          title={item.label}
          description={item.description}
          actions={actions}
        />
        <EmptyState
          illustration={<Illustration name="import-people" decorative />}
          message={ctx.canEdit ? item.empty : "No people yet. Ask an owner or HR to add people."}
          action={
            ctx.canEdit ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="/app/people/new">{say("Add {an employee}")}</Link>
              </Button>
            ) : undefined
          }
          secondary={
            ctx.canEdit && ctx.canEditPay ? (
              <Button asChild variant="outline" className="h-11 rounded-lg px-4">
                <Link href="/app/people/import">Import a file</Link>
              </Button>
            ) : (
              askLira
            )
          }
          noAction="Roles that may not add people are told who can."
          help="add-people"
        />
      </>
    );
  }

  // The panel maps the employee picked from the table; until one is picked, the right-hand
  // column (desktop only) starts on the first employee still to map.
  const picked = ctx.canEdit ? directory.selected : null;
  const panelRow = ctx.canEdit
    ? (picked ??
      directory.rows.find((row) => row.status === "active" && row.missing.length > 0) ??
      directory.rows.find((row) => row.status === "active") ??
      null)
    : null;
  const [formOptions, targets] = panelRow
    ? await Promise.all([
        loadWorkerFormOptions(ctx.supabase, ctx.organisationId, panelRow.id),
        loadMappingTargets(ctx.supabase, ctx.organisationId, [
          ...panelRow.siteIds,
          ...panelRow.projectIds,
        ]),
      ])
    : [null, null];

  const unmapped =
    directory.unmappedCount === 0
      ? "all mapped"
      : `${directory.unmappedCount.toLocaleString("en-NG")} not fully mapped`;
  const filtered = isFiltered(filters);
  // Only the page being shown is rendered and sent to the browser. Search and the filters run
  // first (and their links drop `page`), so changing either starts on page 1.
  const pages = pageWindow(directory.rows.length, requestedPage, size);
  const pageRows = directory.rows.slice(pages.from, pages.to);
  const here: PeopleParams = { filters, size: sizeInLinks, page: pages.page };
  // Slice 12.0: people map to projects of their site's client, so both parts must be on.
  const showProjects = !billingOff(ctx.access) && !projectsOff(ctx.access);
  // Profile pictures of this page's people, in one read.
  const photos = await loadPeoplePhotos(ctx.supabase, ctx.organisationId, {
    workerIds: [...pageRows.map((row) => row.id), ...(panelRow ? [panelRow.id] : [])],
  });
  const mapHref = ctx.canEdit
    ? (row: PeopleRow) => peopleHref({ ...here, map: row.id, set: row.missing[0] })
    : null;

  return (
    <>
      <PageHeader
        back={DASHBOARD}
        eyebrow="People and mapping"
        title={`${plural(directory.activeCount, say("{employee}"), say("{employees}"))} · ${unmapped}`}
        description={say`Every {employee} needs a department, a line manager and {a site}. Line managers approve their reportees' leave and timesheets${showProjects ? "; projects decide whose hours count toward which client" : ""}.`}
        actions={actions}
      />

      <DepartmentTiles
        departments={directory.departments}
        activeCount={directory.activeCount}
        noDepartmentCount={directory.noDepartmentCount}
        selected={filters.dept}
        hrefFor={(dept) => peopleHref({ filters: { ...filters, dept }, size: sizeInLinks })}
      />
      {/* 12.8: a short menu keeps Departments under More settings, so the first one is a link away. */}
      {directory.departments.length === 0 &&
      canAccessHref(ctx.access, "/app/settings/departments") ? (
        <p className="m-0 text-sm text-fg-muted">
          No departments yet. <Link href="/app/settings/departments">Add departments</Link>
        </p>
      ) : null}

      <div className="flex min-w-0 flex-col gap-5 lg:flex-row lg:flex-wrap lg:items-start">
        <section
          aria-label={say("{Employees}")}
          className="flex min-w-0 flex-col gap-3 lg:flex-[999_1_560px]"
        >
          <PeopleSearch query={filters.q} keep={keptParams(filters, sizeInLinks)} />
          <PeopleFiltersForm
            say={say}
            filters={filters}
            options={directory.filterOptions}
            departments={departmentOptions(directory.departments)}
            size={sizeInLinks}
          />
          {/* Search results are announced (the live region stays in the page, hidden while empty,
              so updates are read out); the full count is in the title and under the
              table ("1–25 of 162"). */}
          <p role="status" className="m-0 text-sm text-fg-muted empty:sr-only">
            {filtered
              ? `${plural(directory.rows.length, say("{employee}"), say("{employees}"))} found`
              : ""}
          </p>
          {/* Keyed by the list's URL, so another page or filter starts with nothing ticked. */}
          <RowSelection
            key={peopleHref(here)}
            rowIds={pageRows.map((row) => row.id)}
            matchingCount={directory.rows.length}
            noun={{ one: say("{employee}"), many: say("{employees}") }}
          >
            <PeopleBulkActions
              canManage={ctx.canEdit}
              filters={filters}
              lineManagers={bulkOptions?.lineManagers ?? []}
              departments={bulkOptions?.departments ?? []}
              sites={bulkTargets?.sites ?? []}
              projects={bulkTargets?.projects ?? []}
              showProjects={showProjects}
              today={ctx.today}
            />
            <DataTable
              caption={say("{Employees}")}
              columns={columns(mapHref, showProjects, say, photos)}
              rows={pageRows}
              getRowId={(row) => row.id}
              selectedIds={picked ? [picked.id] : []}
              empty={
                <p className="m-0 px-4 py-8 text-center text-sm text-fg-muted">
                  {say("No {employees} match. ")}
                  <Link href="/app/people">Show everyone</Link>
                </p>
              }
            />
          </RowSelection>
          {directory.rows.length > 0 ? (
            <Pagination
              label={say("{Employee|adj} pages")}
              pages={pages}
              hrefFor={(page) => peopleHref({ ...here, page })}
              sizePicker={
                <PageSizeSelect
                  value={size}
                  cookieName={PEOPLE_PAGE_SIZE_COOKIE}
                  cookiePath="/app"
                  options={PAGE_SIZES.map((option) => ({
                    size: option,
                    href: peopleHref({ ...here, size: option, page: 1 }),
                  }))}
                />
              }
            />
          ) : null}
        </section>

        {ctx.canEdit && formOptions && targets ? (
          <MappingPanel
            worker={panelRow ? toMappingWorker(panelRow) : null}
            avatar={
              panelRow ? (
                <WorkerAvatar
                  workerId={panelRow.id}
                  name={panelRow.name}
                  photo={photos.workers.get(panelRow.id)}
                  size={48}
                />
              ) : undefined
            }
            options={{ ...formOptions, ...targets, showProjects }}
            open={picked !== null}
            startAt={picked ? mapAt : null}
            closeHref={peopleHref(here)}
          />
        ) : null}
      </div>
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/people">) {
  return (
    <RouteGate href="/app/people">
      <PeopleList searchParams={searchParams} />
    </RouteGate>
  );
}
