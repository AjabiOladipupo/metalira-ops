import { Download } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { actsAsOwner } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatNaira, toKobo } from "@/lib/money";
import { ALL_MODULES_ON } from "@/lib/modules";
import { canAccessHref } from "@/lib/nav";
import {
  DEFAULT_REPORT_FILTERS,
  PEOPLE_CHOICES,
  PERIODS,
  adds,
  layoutParams,
  leaveYears,
  parseLayout,
  type ReportLayout,
  type ReportTable,
  type ReportValue,
} from "@/lib/reports/builder";
import { createServerSupabase } from "@/lib/supabase/server";
import { getActiveCompany } from "@/server/identity/company-data";
import { pageSay } from "@/server/identity/company-words";
import { MutationError } from "@/server/identity/mutate";
import { getPageSession } from "@/server/identity/session";
import { loadSavedReports } from "@/server/reports/builder";
import { reportSourcesFor } from "@/server/reports/builder-access";
import { companyToday, loadReport, loadReportChoices } from "@/server/reports/builder-data";

import { RouteGate } from "../../_shell/slots";
import { SaveReport } from "./forms";

export const metadata: Metadata = { title: "Build a report" };

const PATH = "/app/reports/build";
const PREVIEW_ROWS = 50;

const FIELD =
  "h-11 w-full min-w-0 rounded-lg border border-line bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal";

type Option = { value: string; label: string };

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function Select({
  label,
  name,
  value,
  options,
  all,
}: {
  label: string;
  name: string;
  value: string;
  options: readonly Option[];
  /** The blank choice, when there is one. */
  all?: string;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      <span className="text-fg-muted">{label}</span>
      <select name={name} defaultValue={value} className={FIELD}>
        {all ? <option value="">{all}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function shown(value: ReportValue): string {
  if (typeof value === "bigint") return formatNaira(toKobo(value));
  return typeof value === "number" ? value.toLocaleString("en-NG") : value;
}

/**
 * Build a report (slice 4.4a): a kind, its columns and filters, all in the URL; the first rows on
 * screen, the whole table as a CSV. Everything is read as the person, so the figures are the ones
 * their own role allows, whoever saved the layout.
 */
async function Builder({
  searchParams,
}: {
  searchParams: PageProps<"/app/reports/build">["searchParams"];
}) {
  const [params, session, say, company] = await Promise.all([
    searchParams,
    getPageSession(),
    pageSay(),
    getActiveCompany(),
  ]);
  const active = session?.active;
  if (!session || !active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = active;
  const sources = reportSourcesFor(access, company?.modules ?? ALL_MODULES_ON);
  if (sources.length === 0) redirect(NO_ACCESS_PATH);
  const supabase = await createServerSupabase();
  const today = await companyToday(supabase, organisationId);

  const savedId = first(params.saved);
  const layouts = await loadSavedReports(supabase, organisationId, sources);
  const saved = savedId ? layouts.find((r) => r.id === savedId) : undefined;
  // Admin and HR have no Reports page: they come from People.
  const back = canAccessHref(access, "/app/reports", company?.modules ?? ALL_MODULES_ON)
    ? { href: "/app/reports", label: "Reports" }
    : { href: "/app/people", label: "People" };
  const asked = saved?.layout ?? parseLayout(params);
  const source = sources.find((s) => s.id === asked?.source) ?? sources[0]!;
  // A first visit ticks the kind's usual columns and shows nothing until asked.
  const run = Boolean(saved) || first(params.run) === "1" || (asked?.columns.length ?? 0) > 0;
  const layout: ReportLayout =
    asked && asked.source === source.id && run
      ? asked
      : {
          source: source.id,
          columns: [...source.starts],
          filters: DEFAULT_REPORT_FILTERS,
          addUp: false,
        };

  const viewer = { supabase, organisationId, access, today, say };
  const choices = await loadReportChoices(viewer, source.id);

  let table: ReportTable | null = null;
  let problem: string | null = null;
  if (run) {
    try {
      table = await loadReport(viewer, layout);
    } catch (error) {
      if (!(error instanceof MutationError)) throw error;
      problem = error.message;
    }
  }
  if (savedId && !saved) problem = "That saved report was deleted or your role can't open it.";
  const query = layoutParams(layout).toString();
  const f = layout.filters;
  const canChange =
    saved && (saved.createdBy === session.user.id || actsAsOwner(access)) ? saved : null;
  const years = leaveYears(today);

  return (
    <>
      <PageHeader
        back={back}
        eyebrow="Reports"
        title={saved ? saved.name : "Build a report"}
        description="Pick columns and filters. You see only what your role already shows you."
      />
      {layouts.length > 0 ? (
        <nav aria-label="Saved reports" className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-fg-muted">Saved:</span>
          {layouts.map((r) => (
            <Link
              key={r.id}
              href={`${PATH}?saved=${r.id}`}
              aria-current={r.id === saved?.id || undefined}
              className="inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-sm break-words aria-[current]:border-signal"
            >
              {r.name}
            </Link>
          ))}
        </nav>
      ) : null}
      <nav aria-label="Kind of report" className="flex flex-wrap gap-2">
        {sources.map((s) => (
          <Button
            key={s.id}
            asChild
            variant={s.id === source.id ? "default" : "outline"}
            className="h-11 rounded-lg"
          >
            <Link href={`${PATH}?source=${s.id}`} aria-current={s.id === source.id || undefined}>
              {say(s.label)}
            </Link>
          </Button>
        ))}
      </nav>

      <form
        key={query}
        method="get"
        action={PATH}
        aria-label="Report layout"
        className="flex min-w-0 flex-col gap-5 rounded-xl border border-line p-4 sm:p-5"
      >
        <input type="hidden" name="source" value={source.id} />
        <input type="hidden" name="run" value="1" />
        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          <legend className="mb-1 p-0 text-sm font-semibold">Columns</legend>
          <p className="m-0 text-sm text-fg-muted">{say(source.about)}</p>
          <div className="grid grid-cols-2 gap-x-4 sm:grid-cols-3 lg:grid-cols-4">
            {source.columns.map((c) => (
              <label key={c.id} className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="col"
                  value={c.id}
                  defaultChecked={c.always || layout.columns.includes(c.id)}
                  disabled={c.always}
                  className="size-4 shrink-0 accent-signal"
                />
                {say(c.label)}
              </label>
            ))}
          </div>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="addup"
              value="1"
              defaultChecked={layout.addUp}
              className="size-4 shrink-0 accent-signal"
            />
            Add up rows that read the same (for totals by {say("{site}")}, person or month)
          </label>
        </fieldset>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {source.time === "period" ? (
            <>
              <Select label="Dates" name="period" value={f.period} options={PERIODS} />
              <label className="flex min-w-0 flex-col gap-1 text-sm">
                <span className="text-fg-muted">From (for chosen dates)</span>
                <input type="date" name="from" defaultValue={f.from} className={FIELD} />
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-sm">
                <span className="text-fg-muted">To (for chosen dates)</span>
                <input type="date" name="to" defaultValue={f.to} className={FIELD} />
              </label>
            </>
          ) : null}
          {source.time === "year" ? (
            <Select
              label="Leave year"
              name="year"
              value={f.year}
              all="This year"
              options={years.map((y) => ({ value: y, label: y }))}
            />
          ) : null}
          {source.statuses.length > 0 ? (
            <Select
              label="Status"
              name="status"
              value={f.status}
              all="Any status"
              options={source.statuses}
            />
          ) : null}
          {source.peopleStatus ? (
            <Select label="Who" name="people" value={f.people} options={PEOPLE_CHOICES} />
          ) : null}
          {source.person === false ? null : (
            <>
              <Select
                label={say("{Site}")}
                name="site"
                value={f.site}
                all={say("All {sites}")}
                options={[...choices.sites, { value: "none", label: say("No {site}") }]}
              />
              <Select
                label="Department"
                name="dept"
                value={f.dept}
                all="All departments"
                options={[...choices.departments, { value: "none", label: "No department" }]}
              />
              <Select
                label="Job title"
                name="title"
                value={f.title}
                all="All job titles"
                options={choices.jobTitles}
              />
              {choices.categories.length > 0 ? (
                <Select
                  label="Category"
                  name="category"
                  value={f.category}
                  all="All categories"
                  options={choices.categories}
                />
              ) : null}
              {choices.groups.length > 0 ? (
                <Select
                  label="Saved group"
                  name="group"
                  value={f.group}
                  all="No group"
                  options={choices.groups}
                />
              ) : null}
            </>
          )}
        </div>
        <div>
          <Button type="submit" className="h-11 rounded-lg">
            Show report
          </Button>
        </div>
      </form>

      {problem ? (
        <p role="alert" className="m-0 text-sm">
          {problem}
        </p>
      ) : null}

      {table ? (
        <section aria-label="Report" className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="m-0 text-sm text-fg-muted" data-testid="report-count">
              {table.rows.length.toLocaleString("en-NG")} {table.rows.length === 1 ? "row" : "rows"}
              {table.rows.length > PREVIEW_ROWS
                ? `. The first ${PREVIEW_ROWS} are shown; the download has them all.`
                : ""}
            </p>
            {table.rows.length > 0 ? (
              <Button asChild className="h-11 rounded-lg">
                <a href={`${PATH}/download?${query}`} download>
                  <Download strokeWidth={1.75} aria-hidden />
                  Download CSV
                </a>
              </Button>
            ) : null}
          </div>
          {table.rows.length > 0 ? (
            <div className="max-w-full overflow-x-auto rounded-xl border border-line">
              <table className="w-full border-collapse text-sm" data-testid="report-table">
                <thead>
                  <tr>
                    {table.columns.map((c) => (
                      <th
                        key={c.id}
                        scope="col"
                        className={`border-b border-line px-3 py-2 font-medium whitespace-nowrap text-fg-muted ${adds(c.kind) ? "text-right" : "text-left"}`}
                      >
                        {say(c.label)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.slice(0, PREVIEW_ROWS).map((row, i) => (
                    <tr key={i} className="border-b border-line last:border-0">
                      {row.map((value, j) => (
                        <td
                          key={table.columns[j]!.id}
                          className={`px-3 py-2 align-top whitespace-nowrap ${adds(table.columns[j]!.kind) ? "text-right tabular-nums" : ""}`}
                        >
                          {shown(value)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="m-0 text-sm text-fg-muted">
              Nothing matches. Change the filters or the dates.
            </p>
          )}
        </section>
      ) : null}

      {table ? <SaveReport key={canChange?.id ?? "new"} query={query} saved={canChange} /> : null}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/reports/build">) {
  return (
    <RouteGate href={PATH}>
      <Builder searchParams={searchParams} />
    </RouteGate>
  );
}
