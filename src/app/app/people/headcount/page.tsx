import type { Metadata } from "next";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { departmentOptions } from "@/lib/departments";
import {
  addMonths,
  chooseFirstMonth,
  gapOf,
  gapWords,
  HEADCOUNT_AHEAD,
  HEADCOUNT_BACK,
  HEADCOUNT_MONTHS,
  monthName,
  monthStart,
  shortSentences,
  type HeadcountLine,
} from "@/lib/headcount-plan";
import { siteLabel } from "@/lib/office-sites";
import { cn } from "@/lib/utils";
import { pageSay } from "@/server/identity/company-words";
import { loadHeadcount } from "@/server/people/headcount";
import { peoplePageContext } from "@/server/people/page-context";
import { loadDepartments, loadPeopleDirectory } from "@/server/people/people-data";

import { RouteGate } from "../../_shell/slots";
import { FirstMonth, PlanForm } from "./headcount-forms";

export const metadata: Metadata = { title: "Headcount plan" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

const monthOptions = (from: string, count: number) =>
  Array.from({ length: count }, (_, i) => addMonths(from, i)).map((m) => ({
    value: m,
    label: monthName(m),
  }));

function Line({ line }: { line: HeadcountLine }) {
  return (
    <li
      className="flex flex-col gap-2 rounded-xl border border-line p-4"
      data-testid="headcount-line"
    >
      <h2 className="m-0 type-h3 break-words">
        {line.place}
        {line.jobTitle ? `: ${line.jobTitle}` : ""}
      </h2>
      <p className="m-0 text-sm text-fg-muted">
        {line.siteId ? "Mapped there" : "Department, with those under it"}
        {line.jobTitle ? "" : ", everyone"}
      </p>
      <table className="w-full border-collapse text-sm tabular-nums">
        <thead>
          <tr className="text-left text-fg-muted">
            <th className="py-1 pr-2 font-medium">Month</th>
            <th className="py-1 pr-2 text-right font-medium">Planned</th>
            <th className="py-1 pr-2 text-right font-medium">Actual</th>
            <th className="py-1 text-right font-medium">Difference</th>
          </tr>
        </thead>
        <tbody>
          {line.months.map((m) => {
            const gap = gapOf(m);
            return (
              <tr key={m.month} className="border-t border-line">
                <td className="py-1.5 pr-2">{monthName(m.month)}</td>
                <td className="py-1.5 pr-2 text-right">{m.planned ?? "None"}</td>
                <td className="py-1.5 pr-2 text-right">{m.actual}</td>
                <td className={cn("py-1.5 text-right", gap.kind === "short" && "font-bold")}>
                  {gapWords(gap)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="m-0 text-sm text-fg-muted">
        Plan:{" "}
        {line.changes.map((c) => `${c.planned ?? "none"} from ${monthName(c.month)}`).join(", ")}
      </p>
    </li>
  );
}

/** People > Headcount plan (slice 5.3a). Counts only: no pay figure is on this page. */
async function Headcount({
  searchParams,
}: {
  searchParams: PageProps<"/app/people/headcount">["searchParams"];
}) {
  const [query, ctx, say] = await Promise.all([searchParams, peoplePageContext(), pageSay()]);
  const current = monthStart(ctx.today);
  const from = chooseFirstMonth(first(query.from), current);
  const [lines, departments, sites, directory] = await Promise.all([
    loadHeadcount(ctx.supabase, ctx.organisationId, from, HEADCOUNT_MONTHS),
    loadDepartments(ctx.supabase, ctx.organisationId),
    ctx.supabase
      .from("sites")
      .select("id, name, kind, status")
      .eq("organisation_id", ctx.organisationId)
      .eq("is_placeholder", false)
      .neq("status", "archived")
      .order("name")
      .limit(1000),
    loadPeopleDirectory(ctx.supabase, ctx.organisationId, ctx.today, {}, ctx.access),
  ]);
  if (sites.error) throw new Error(`Could not read places (${sites.error.code})`);
  const short = shortSentences(lines, current);
  const fromOptions = monthOptions(
    addMonths(current, -HEADCOUNT_BACK),
    HEADCOUNT_BACK + HEADCOUNT_AHEAD + 1,
  ).map((o) => ({ value: o.value.slice(0, 7), label: o.label }));

  return (
    <>
      <PageHeader
        back={{ href: "/app/people", label: say("{Employees}") }}
        eyebrow="People"
        title="Headcount plan"
        description="How many people each place should have, against how many it has. Counts only: it changes nothing about pay or rotas."
      />
      {lines.length === 0 ? (
        <EmptyState
          message="Nothing planned for these months. Set a number below."
          noAction="The form to set a number is below."
          help="headcount-plan"
        />
      ) : (
        <section aria-label="Short" className="flex flex-col gap-1" data-testid="headcount-short">
          {short.length === 0 ? (
            <p className="m-0 text-lg font-bold">Nothing short in the months shown.</p>
          ) : (
            short.map((s) => (
              <p key={s} className="m-0 text-lg font-bold">
                {s}
              </p>
            ))
          )}
        </section>
      )}
      <FirstMonth value={from.slice(0, 7)} options={fromOptions} />
      {lines.length > 0 ? (
        <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 xl:grid-cols-2">
          {lines.map((line) => (
            <Line key={`${line.siteId ?? line.departmentId}:${line.jobTitle ?? ""}`} line={line} />
          ))}
        </ul>
      ) : null}
      <p className="m-0 max-w-2xl text-sm text-fg-muted">
        Actual is who is employed on the month&apos;s last day (today for this month). A later month
        counts people already recorded, so leavers with an end date drop out. Job titles and
        departments are as recorded now.
      </p>
      <section aria-labelledby="set" className="flex flex-col gap-3">
        <h2 id="set" className="m-0 text-lg font-bold">
          Set a number
        </h2>
        <PlanForm
          sites={sites.data.map((s) => ({ value: s.id, label: siteLabel(s, true) }))}
          departments={departmentOptions(departments)}
          titles={directory.filterOptions.jobTitles.map((o) => o.value)}
          months={monthOptions(current, HEADCOUNT_AHEAD + 1)}
          siteWord={say("{Site}")}
        />
      </section>
    </>
  );
}

export default function Page(props: PageProps<"/app/people/headcount">) {
  return (
    <RouteGate href="/app/people/headcount">
      <div className="flex flex-col gap-6">
        <Headcount searchParams={props.searchParams} />
      </div>
    </RouteGate>
  );
}
