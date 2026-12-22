import { labelInWords } from "@/lib/label-words";
import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PageTabs } from "@/components/dashboard/page-tabs";
import { EmptyState } from "@/components/empty-state";
import { KpiTile } from "@/components/kpi-tile";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { billingOff, hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { canAccessHref } from "@/lib/nav";
import { formatDate, lagosToday } from "@/lib/dates";
import { formatNaira, sumKobo, type Kobo } from "@/lib/money";
import {
  COST_SCHEDULE_LABELS,
  COST_TAG_KINDS,
  COST_TAG_LABELS,
  COST_WRITERS,
  addMonths,
  costLines,
  parseMonthParam,
  totalsBy,
  type CostLine,
  type CostTagKind,
  type Month,
} from "@/lib/revenue/costs";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadTaggableProjects } from "@/server/projects/projects";
import { loadCostCategories, loadCostEntries, type CostEntryView } from "@/server/revenue/costs";

import { RouteGate } from "../_shell/slots";
import {
  AddCategoryForm,
  ArchiveCategoryButton,
  CostEvidenceButton,
  LogCostForm,
  ReverseCostForm,
  SeedCategoriesForm,
  type Option,
} from "./_components/cost-forms";

export const metadata: Metadata = { title: "Costs" };

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "October 2026". */
function monthLabel(month: Month): string {
  return `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const money = (kobo: Kobo) => formatNaira(kobo);

function scheduleLine(entry: CostEntryView): string {
  switch (entry.schedule) {
    case "one_off":
      return `${COST_SCHEDULE_LABELS.one_off}, ${formatDate(entry.entryDate)}`;
    case "recurring_monthly":
      return `${money(entry.amountKobo < 0n ? -entry.amountKobo : entry.amountKobo)} a month from ${monthLabel(entry.startMonth)}${entry.endMonth ? ` to ${monthLabel(entry.endMonth)}` : ""}`;
    case "spread":
      return `${money(entry.amountKobo < 0n ? -entry.amountKobo : entry.amountKobo)} over ${entry.spreadMonths} months from ${monthLabel(entry.startMonth)}`;
  }
}

async function loadNames(
  supabase: Awaited<ReturnType<typeof createServerSupabase>>,
  orgId: string,
  billing: boolean,
) {
  const [sites, clients, contracts, workers] = await Promise.all([
    supabase.from("sites").select("id, name, kind").eq("organisation_id", orgId).order("name"),
    supabase.from("clients").select("id, name").eq("organisation_id", orgId).order("name"),
    supabase
      .from("contracts")
      .select("id, name, reference")
      .eq("organisation_id", orgId)
      .order("name"),
    supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id, status")
      .eq("organisation_id", orgId)
      .order("first_name")
      .limit(2000),
  ]);
  for (const r of [sites, clients, contracts, workers]) {
    if (r.error) throw new Error(`Could not read names (${r.error.code})`);
  }
  const tags: Record<Exclude<CostTagKind, "overhead">, Option[]> = {
    site: (sites.data ?? [])
      .filter((s) => billing || s.kind === "office")
      .map((s) => ({ value: s.id, label: s.name })),
    client: (clients.data ?? []).map((c) => ({ value: c.id, label: c.name })),
    contract: (contracts.data ?? []).map((c) => ({
      value: c.id,
      label: `${c.name} (${c.reference})`,
    })),
    worker: (workers.data ?? [])
      .filter((w) => w.status !== "ended")
      .map((w) => ({ value: w.id, label: `${w.first_name} ${w.last_name} · ${w.staff_id}` })),
  };
  const names = new Map<string, string>();
  for (const s of sites.data ?? []) names.set(s.id, s.name);
  for (const c of clients.data ?? []) names.set(c.id, c.name);
  for (const c of contracts.data ?? []) names.set(c.id, c.name);
  for (const w of workers.data ?? []) names.set(w.id, `${w.first_name} ${w.last_name}`);
  return { tags, names };
}

/**
 * Costs (slice 7.1; docs/PHASE_7.md "What 7.1 built"): a month's costs by category and by what
 * they are for, the entries that count in it, and for writers (owner, super admin, Finance, the
 * operations manager) the Log a cost form first, Reverse, and the categories in Set up (slice
 * 13.4). Admins read only.
 */
async function Costs({ searchParams }: { searchParams: PageProps<"/app/costs">["searchParams"] }) {
  const say = await pageSay();
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const canWrite = hasAnyPack(access, COST_WRITERS);
  const supabase = await createServerSupabase();
  const today = lagosToday();
  const query = await searchParams;
  const month = parseMonthParam(first(query.month)) ?? `${today.slice(0, 7)}-01`;
  const categoryFilter = first(query.category) ?? "";
  const tagFilter = (COST_TAG_KINDS as readonly string[]).includes(first(query.tag) ?? "")
    ? (first(query.tag) as CostTagKind)
    : null;
  const rebillFilter =
    first(query.rebillable) === "yes" || first(query.rebillable) === "no"
      ? first(query.rebillable)
      : null;

  const canSeeProjects = canAccessHref(access, "/app/projects");
  // Slice 12.0: with Clients and billing off a cost is for a site or a person, never rebilled.
  const billing = !billingOff(access);
  const tagKinds = COST_TAG_KINDS.filter((k) => billing || (k !== "client" && k !== "contract"));
  const [categories, entries, { tags, names }, projects] = await Promise.all([
    loadCostCategories(supabase, organisationId),
    loadCostEntries(supabase, organisationId, month, month),
    loadNames(supabase, organisationId, billing),
    // Slice 8.0: a cost may also be counted on a project (never a cancelled one).
    canSeeProjects ? loadTaggableProjects(supabase, organisationId) : Promise.resolve([]),
  ]);
  const projectName = new Map(projects.map((p) => [p.value, p.label]));
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const categoryKind = new Map(categories.map((c) => [c.id, c.kind]));
  const reversed = new Set(entries.flatMap((e) => (e.reversesId ? [e.reversesId] : [])));

  const keep = (l: { categoryId: string; tagKind: CostTagKind; rebillable: boolean }) =>
    (!categoryFilter || l.categoryId === categoryFilter) &&
    (!tagFilter || l.tagKind === tagFilter) &&
    (rebillFilter === null || l.rebillable === (rebillFilter === "yes"));
  const lines: CostLine[] = costLines(entries, month, month).filter(keep);
  const amountOf = new Map(lines.map((l) => [l.entryId, l.amountKobo]));
  const shown = entries
    .filter((e) => amountOf.has(e.id))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

  const total = sumKobo(lines.map((l) => l.amountKobo));
  const direct = sumKobo(
    lines.filter((l) => categoryKind.get(l.categoryId) === "direct").map((l) => l.amountKobo),
  );
  const rebillable = sumKobo(lines.filter((l) => l.rebillable).map((l) => l.amountKobo));
  const byCategory = totalsBy(lines, (l) => l.categoryId).sort((a, b) =>
    (categoryName.get(a.key) ?? "").localeCompare(categoryName.get(b.key) ?? ""),
  );
  // Slice 12.0: clients and contracts aren't named while Clients and billing is off.
  const tagName = (kind: string, id: string | null) =>
    names.get(id ?? "") ??
    (!billing && (kind === "client" || kind === "contract") ? "Kept from before" : "Not found");
  const tagLabel = (l: CostLine) =>
    l.tagKind === "overhead"
      ? "Overhead"
      : `${labelInWords(COST_TAG_LABELS[l.tagKind], say)}: ${tagName(l.tagKind, l.tagId)}`;
  const byTag = totalsBy(lines, tagLabel).sort((a, b) => a.key.localeCompare(b.key));

  const activeCategories = categories.filter((c) => c.status === "active");
  const href = (m: Month) => {
    const p = new URLSearchParams({ month: m.slice(0, 7) });
    if (categoryFilter) p.set("category", categoryFilter);
    if (tagFilter) p.set("tag", tagFilter);
    if (rebillFilter) p.set("rebillable", rebillFilter);
    return `/app/costs?${p.toString()}`;
  };
  // Slice 13.4: the daily form first, the categories in a tab of their own (writers only).
  const setUp = canWrite && first(query.tab) === "setup";
  const filtersOn = [categoryFilter, tagFilter, rebillFilter].filter(Boolean).length;
  const thisMonth = `${today.slice(0, 7)}-01`;

  return (
    <>
      <PageHeader
        eyebrow="Money overview"
        title="Costs"
        description={`${monthLabel(month)}: ${money(total)} across ${shown.length} ${shown.length === 1 ? "cost" : "costs"}`}
        actions={
          <nav aria-label="Month" className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={href(addMonths(month, -1))}>Previous month</Link>
            </Button>
            {month !== thisMonth ? (
              <Button asChild variant="outline" size="sm">
                <Link href={href(thisMonth)}>This month</Link>
              </Button>
            ) : null}
            <Button asChild variant="outline" size="sm">
              <Link href={href(addMonths(month, 1))}>Next month</Link>
            </Button>
          </nav>
        }
      />

      {canWrite ? (
        <PageTabs
          label="Costs"
          current={setUp ? "setup" : "month"}
          tabs={[
            { id: "month", label: "Costs", href: href(month) },
            { id: "setup", label: "Set up", href: "/app/costs?tab=setup" },
          ]}
        />
      ) : null}

      {setUp ? (
        <section aria-labelledby="cost-categories" className="flex flex-col gap-3">
          <h2 id="cost-categories" className="m-0 type-h3">
            Categories
          </h2>
          <p className="m-0 text-sm text-fg-muted">
            {say("Direct costs belong to {a site}")}
            {billing ? ", contract, client" : ""} or person; overhead is the company&apos;s own.
            Archive a category you no longer use; its costs stay.
          </p>
          {categories.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {categories.map((c) => (
                <li
                  key={c.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line px-4 py-2"
                >
                  <span>
                    {c.name}{" "}
                    <span className="text-sm text-fg-muted">
                      · {c.kind === "direct" ? "Direct" : "Overhead"}
                      {c.status === "archived" ? " · Archived" : ""}
                    </span>
                  </span>
                  <ArchiveCategoryButton categoryId={c.id} archived={c.status === "archived"} />
                </li>
              ))}
            </ul>
          ) : null}
          <AddCategoryForm />
        </section>
      ) : (
        <>
          {canWrite ? (
            <section aria-labelledby="log-cost" className="flex flex-col gap-3">
              <h2 id="log-cost" className="m-0 type-h3">
                Log a cost
              </h2>
              {activeCategories.length === 0 ? (
                <EmptyState
                  message="No cost categories yet. Add the suggested ones, or your own in Set up."
                  action={<SeedCategoriesForm />}
                />
              ) : (
                <LogCostForm
                  categories={activeCategories.map((c) => ({
                    value: c.id,
                    label: `${c.name} (${c.kind})`,
                  }))}
                  overheadCategoryIds={activeCategories
                    .filter((c) => c.kind === "overhead")
                    .map((c) => c.id)}
                  tags={tags}
                  billing={billing}
                  projects={projects}
                  today={today}
                />
              )}
            </section>
          ) : null}

          <form
            method="get"
            action="/app/costs"
            aria-label="Filter costs"
            className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-end gap-3"
          >
            <label className="flex flex-col gap-1.5 text-[13px] font-medium">
              Month
              <input
                type="month"
                name="month"
                defaultValue={month.slice(0, 7)}
                className="h-11 rounded-lg border border-line bg-background px-3 text-[15px]"
              />
            </label>
            <label className="flex flex-col gap-1.5 text-[13px] font-medium">
              Category
              <select
                name="category"
                defaultValue={categoryFilter}
                className="h-11 rounded-lg border border-line bg-background px-3 text-[15px]"
              >
                <option value="">Any</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-[13px] font-medium">
              For
              <select
                name="tag"
                defaultValue={tagFilter ?? ""}
                className="h-11 rounded-lg border border-line bg-background px-3 text-[15px]"
              >
                <option value="">Any</option>
                {tagKinds.map((k) => (
                  <option key={k} value={k}>
                    {labelInWords(COST_TAG_LABELS[k], say)}
                  </option>
                ))}
              </select>
            </label>
            {billing ? (
              <label className="flex flex-col gap-1.5 text-[13px] font-medium">
                Rebillable
                <select
                  name="rebillable"
                  defaultValue={rebillFilter ?? ""}
                  className="h-11 rounded-lg border border-line bg-background px-3 text-[15px]"
                >
                  <option value="">Any</option>
                  <option value="yes">Rebillable</option>
                  <option value="no">Not rebillable</option>
                </select>
              </label>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="outline">
                Show
              </Button>
              {filtersOn > 0 ? (
                <Button asChild variant="ghost">
                  <Link href={`/app/costs?month=${month.slice(0, 7)}`}>Clear filters</Link>
                </Button>
              ) : null}
            </div>
          </form>

          <section aria-labelledby="month-view" className="flex flex-col gap-4">
            <h2 id="month-view" className="m-0 type-h3">
              {monthLabel(month)}
            </h2>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
              <KpiTile label="Total" value={money(total)} variant="filled" />
              <KpiTile label="Direct" value={money(direct)} variant="filled" />
              <KpiTile label="Overhead" value={money(total - direct)} variant="filled" />
              {billing ? (
                <KpiTile label="Rebillable" value={money(rebillable)} variant="filled" />
              ) : null}
            </div>
            {canAccessHref(access, "/app/revenue/overhead") ? (
              <p className="m-0 text-sm">
                <Link href={`/app/revenue/overhead?month=${month.slice(0, 7)}`}>
                  {say("Overhead shares by {site}")}
                </Link>
              </p>
            ) : null}
            {lines.length === 0 ? null : (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))] gap-6">
                <TotalsTable
                  caption="By category"
                  testId="costs-by-category"
                  rows={byCategory.map((t) => ({
                    label: categoryName.get(t.key) ?? "Not found",
                    amount: money(t.amountKobo),
                  }))}
                />
                <TotalsTable
                  caption="By what it is for"
                  testId="costs-by-tag"
                  rows={byTag.map((t) => ({ label: t.key, amount: money(t.amountKobo) }))}
                />
              </div>
            )}
          </section>

          <section aria-labelledby="cost-list" className="flex flex-col gap-3">
            <h2 id="cost-list" className="m-0 type-h3">
              {shown.length} {shown.length === 1 ? "cost" : "costs"} in {monthLabel(month)}
            </h2>
            {shown.length === 0 ? (
              <EmptyState
                message={
                  filtersOn > 0
                    ? "No costs match these filters this month."
                    : `No costs count in ${monthLabel(month)}.`
                }
                action={
                  filtersOn > 0 ? (
                    <Button asChild variant="outline" className="h-11 rounded-lg px-5">
                      <Link href={`/app/costs?month=${month.slice(0, 7)}`}>
                        Show every cost this month
                      </Link>
                    </Button>
                  ) : canWrite ? (
                    <Button asChild className="h-11 rounded-lg px-5">
                      <Link href="#log-cost">Log a cost</Link>
                    </Button>
                  ) : undefined
                }
                noAction="Roles that may not log costs see the sentence only."
              />
            ) : (
              <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="cost-entries">
                {shown.map((e) => (
                  <li
                    key={e.id}
                    className="flex flex-col gap-2 rounded-xl border border-line px-4 py-3"
                    data-testid="cost-entry"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
                      <div className="flex min-w-0 flex-col gap-1">
                        <span className="font-semibold">{e.description}</span>
                        <span className="text-sm text-fg-muted">
                          {categoryName.get(e.categoryId) ?? "Not found"} ·{" "}
                          {e.tagKind === "overhead"
                            ? "Overhead"
                            : `${labelInWords(COST_TAG_LABELS[e.tagKind], say)}: ${tagName(e.tagKind, e.tagId)}`}
                          {billing && e.rebillable ? " · Rebillable" : ""}
                        </span>
                        {e.projectId && projectName.has(e.projectId) ? (
                          <span className="text-sm text-fg-muted">
                            Project:{" "}
                            <Link href={`/app/projects/${e.projectId}`}>
                              {projectName.get(e.projectId)}
                            </Link>
                          </span>
                        ) : null}
                        <span className="text-sm text-fg-muted">{scheduleLine(e)}</span>
                        {e.reversesId ? (
                          <Status tone="partial">Reversal: {e.reason}</Status>
                        ) : reversed.has(e.id) ? (
                          <Status tone="pending">Reversed</Status>
                        ) : null}
                      </div>
                      <span className="font-semibold tabular-nums" data-testid="cost-month-amount">
                        {money(amountOf.get(e.id) ?? 0n)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-start gap-4">
                      {e.hasEvidence ? <CostEvidenceButton entryId={e.id} /> : null}
                      {canWrite && !e.reversesId && !reversed.has(e.id) ? (
                        <details className="w-full max-w-md">
                          <summary className="cursor-pointer text-sm font-semibold">
                            Reverse
                          </summary>
                          <div className="pt-2">
                            <ReverseCostForm entryId={e.id} />
                          </div>
                        </details>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </>
  );
}

function TotalsTable({
  caption,
  rows,
  testId,
}: {
  caption: string;
  rows: { label: string; amount: string }[];
  testId: string;
}) {
  return (
    <table className="w-full border-collapse text-sm" data-testid={testId}>
      <caption className="pb-2 text-left font-semibold">{caption}</caption>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label} className="border-t border-line">
            <th scope="row" className="py-2 pr-4 text-left font-normal">
              {r.label}
            </th>
            <td className="py-2 text-right tabular-nums">{r.amount}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function Page(props: PageProps<"/app/costs">) {
  return (
    <RouteGate href="/app/costs">
      <Costs searchParams={props.searchParams} />
    </RouteGate>
  );
}
