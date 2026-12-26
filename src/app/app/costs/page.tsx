import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { FilterBar, type DashboardFilter } from "@/components/dashboard/filter-bar";
import { PageTabs } from "@/components/dashboard/page-tabs";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { billingOff, hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { lagosToday } from "@/lib/dates";
import { labelInWords } from "@/lib/label-words";
import { formatNaira } from "@/lib/money";
import { canAccessHref } from "@/lib/nav";
import {
  COST_TAG_KINDS,
  COST_TAG_LABELS,
  COST_WRITERS,
  addMonths,
  costLines,
  monthLabel,
  parseMonthParam,
  type CostTagKind,
  type Month,
} from "@/lib/revenue/costs";
import {
  costCards,
  filterCostLines,
  notAtASite,
  waitingFigure,
  type CostFilter,
} from "@/lib/revenue/cost-dashboard";
import { trendMonths } from "@/lib/revenue/margins";
import { createServerSupabase } from "@/lib/supabase/server";
import type { Say } from "@/lib/words";
import { loadPurchaseState } from "@/server/business/purchases";
import { pageSay } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";
import { loadTaggableProjects } from "@/server/projects/projects";
import {
  loadCostNames,
  loadWaitingToRebill,
  type CostNames,
} from "@/server/revenue/cost-dashboard";
import { loadCostCategories, loadCostEntries } from "@/server/revenue/costs";
import { TOO_MANY_ROWS_MESSAGE, TooManyRowsError } from "@/server/supabase/read-all";

import { canOpenPages } from "../_shell/can-open";
import { RouteGate } from "../_shell/slots";
import { siteLabels } from "../revenue/_components/overview";
import {
  AddCategoryForm,
  ArchiveCategoryButton,
  LogCostForm,
  SeedCategoriesForm,
  type Option,
} from "./_components/cost-forms";
import { CostFitSection } from "./_components/cost-fit";
import { CostList } from "./_components/cost-list";
import { CostsBreakdown, CostsOverview } from "./_components/costs-overview";

export const metadata: Metadata = { title: "Costs" };

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** The months offered: the next one, and two years back; the chosen one even when it is further. */
function monthOptions(thisMonth: Month, chosen: Month): Month[] {
  const months = Array.from({ length: 26 }, (_, i) => addMonths(thisMonth, 1 - i));
  return months.includes(chosen)
    ? months
    : [...months, chosen].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
}

const byLabel = (a: Option, b: Option) => a.label.localeCompare(b.label);

/** What a new cost can be for, by kind. */
function tagOptions(
  names: CostNames,
  sites: readonly Option[],
): Record<Exclude<CostTagKind, "overhead">, Option[]> {
  return {
    site: [...sites],
    client: [...names.clients].map(([value, label]) => ({ value, label })).sort(byLabel),
    contract: [...names.contracts]
      .map(([value, c]) => ({ value, label: `${c.name} (${c.reference})` }))
      .sort(byLabel),
    worker: [...names.workers]
      .filter(([, w]) => !w.ended)
      .map(([value, w]) => ({ value, label: `${w.name} · ${w.staffId}` }))
      .sort(byLabel),
  };
}

const forLabels = (say: Say): Record<CostTagKind, string> => ({
  site: say("For {a site}"),
  contract: "For a contract",
  client: "For a client",
  worker: "For a person",
  overhead: "For overheads",
});

/**
 * Costs (slice 7.1; the dashboard format from slice 13.12, docs/PHASE_13.md): a month's costs
 * logged, split into direct and overheads, what waits to be rebilled, by month and by category, how
 * it fits Money overview, then every cost. Writers (owner, super admin, Finance, the operations
 * manager) also have Log a cost, Reverse and the categories in Set up; admins read only.
 */
async function Costs({ searchParams }: { searchParams: PageProps<"/app/costs">["searchParams"] }) {
  const say = await pageSay();
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const canWrite = hasAnyPack(access, COST_WRITERS);
  const supabase = await createServerSupabase();
  const today = lagosToday();
  const thisMonth = `${today.slice(0, 7)}-01`;
  const query = await searchParams;
  const month = parseMonthParam(first(query.month)) ?? thisMonth;
  const months = trendMonths(month);
  const asked = first(query.tab);
  const tab = canWrite && (asked === "setup" || asked === "log") ? asked : "month";

  const canSeeProjects = canAccessHref(access, "/app/projects");
  const buying = (await loadPurchaseState(supabase, organisationId))?.enabled === true;
  const billsLink = buying && canAccessHref(access, "/app/costs/bills");
  // Slice 12.0: with Clients and billing off a cost is for a site or a person, never rebilled.
  const billing = !billingOff(access);
  const tagKinds = COST_TAG_KINDS.filter((k) => billing || (k !== "client" && k !== "contract"));
  const [categories, entries, names, projects, waiting, opens] = await Promise.all([
    loadCostCategories(supabase, organisationId),
    // A read too long to finish gives no figures at all, never a part of them.
    loadCostEntries(supabase, organisationId, months[0] ?? month, month).catch((e: unknown) => {
      if (e instanceof TooManyRowsError) return null;
      throw e;
    }),
    loadCostNames(supabase, organisationId),
    // Slice 8.0: a cost may also be counted on a project (never a cancelled one).
    canSeeProjects ? loadTaggableProjects(supabase, organisationId) : [],
    loadWaitingToRebill(supabase, organisationId, access, month, today),
    canOpenPages("/app/revenue", "/app/revenue/overhead", "/app/unbilled"),
  ]);
  const labels = siteLabels(names);
  const sites = [...names.sites]
    .filter(([, s]) => billing || s.office)
    .map(([value]) => ({ value, label: labels.get(value) ?? "Not found" }))
    .sort(byLabel);

  // Filters only narrow: anything in the address that isn't on offer is ignored.
  const filter: CostFilter = {
    siteId: sites.find((s) => s.value === first(query.site))?.value ?? null,
    categoryId: categories.find((c) => c.id === first(query.category))?.id ?? null,
    tag: tagKinds.find((k) => k === first(query.tag)) ?? null,
    rebillable:
      billing && first(query.rebillable) === "yes"
        ? true
        : billing && first(query.rebillable) === "no"
          ? false
          : null,
  };
  const href = (change: Record<string, string | null>) => {
    const p = new URLSearchParams({ month: month.slice(0, 7) });
    if (filter.categoryId) p.set("category", filter.categoryId);
    if (filter.siteId) p.set("site", filter.siteId);
    if (filter.tag) p.set("tag", filter.tag);
    if (filter.rebillable !== null) p.set("rebillable", filter.rebillable ? "yes" : "no");
    for (const [k, v] of Object.entries(change)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    return `/app/costs?${p.toString()}`;
  };
  const narrowed =
    filter.categoryId !== null ||
    filter.siteId !== null ||
    filter.tag !== null ||
    filter.rebillable !== null;
  const clearHref = `/app/costs?month=${month.slice(0, 7)}`;
  const activeCategories = categories.filter((c) => c.status === "active");
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));

  const trend = filterCostLines(costLines(entries ?? [], months[0] ?? month, month), filter);
  const lines = trend.filter((l) => l.month === month);
  const amountOf = new Map(lines.map((l) => [l.entryId, l.amountKobo]));
  const shown = (entries ?? [])
    .filter((e) => amountOf.has(e.id))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  const cards = costCards(lines, names.sites);
  const site = filter.siteId ? names.sites.get(filter.siteId) : undefined;
  const siteName = filter.siteId ? (labels.get(filter.siteId) ?? null) : null;

  // Slice 12.0: clients and contracts aren't named while Clients and billing is off.
  const tagLabel = (kind: CostTagKind, id: string | null) => {
    if (kind === "overhead") return "Overhead";
    const key = id ?? "";
    const name = {
      site: labels.get(key),
      client: names.clients.get(key),
      contract: names.contracts.get(key)?.name,
      worker: names.workers.get(key)?.name,
    }[kind];
    const none = !billing && (kind === "client" || kind === "contract");
    return `${labelInWords(COST_TAG_LABELS[kind], say)}: ${name ?? (none ? "Kept from before" : "Not found")}`;
  };

  const filters: DashboardFilter[] = [
    {
      id: "month",
      label: "Month",
      value: month,
      on: true,
      short: `${monthLabel(month).slice(0, 3)} ${month.slice(0, 4)}`,
      options: monthOptions(thisMonth, month).map((m) => ({
        value: m,
        label: monthLabel(m),
        href: href({ month: m.slice(0, 7) }),
      })),
    },
    {
      id: "category",
      label: "Category",
      value: filter.categoryId ?? "",
      on: filter.categoryId !== null,
      options: [
        { value: "", label: "All categories", href: href({ category: null }) },
        ...categories.map((c) => ({
          value: c.id,
          label: c.name,
          href: href({ category: c.id }),
        })),
      ],
    },
    ...(sites.length > 0
      ? [
          {
            id: "site",
            label: say("{Site}"),
            value: filter.siteId ?? "",
            on: filter.siteId !== null,
            options: [
              { value: "", label: say("All {sites}"), href: href({ site: null }) },
              ...sites.map((s) => ({ ...s, href: href({ site: s.value }) })),
            ],
          },
        ]
      : []),
    {
      id: "tag",
      label: "What it is for",
      value: filter.tag ?? "",
      on: filter.tag !== null,
      options: [
        { value: "", label: "For anything", href: href({ tag: null }) },
        ...tagKinds.map((k) => ({
          value: k,
          label: forLabels(say)[k],
          href: href({ tag: k }),
        })),
      ],
    },
    ...(billing
      ? [
          {
            id: "rebillable",
            label: "Rebillable",
            value: filter.rebillable === null ? "" : filter.rebillable ? "yes" : "no",
            on: filter.rebillable !== null,
            options: [
              { value: "", label: "Rebillable or not", href: href({ rebillable: null }) },
              { value: "yes", label: "Rebillable", href: href({ rebillable: "yes" }) },
              { value: "no", label: "Not rebillable", href: href({ rebillable: "no" }) },
            ],
          },
        ]
      : []),
  ];
  const step = (m: Month, text: string) => (
    <Button asChild variant="outline" size="sm" className="rounded-full max-sm:h-11 max-sm:px-4">
      <Link href={href({ month: m.slice(0, 7) })} scroll={false}>
        {text}
      </Link>
    </Button>
  );
  const noCategories = canWrite && activeCategories.length === 0;
  const seed = (
    <EmptyState
      message="No cost categories yet. Add the suggested ones, or your own in Set up."
      action={<SeedCategoriesForm />}
    />
  );
  const headline =
    entries === null
      ? "What the company spent, by month."
      : shown.length === 0
        ? `No costs count in ${monthLabel(month)}${narrowed ? " with these filters" : ""}.`
        : `${formatNaira(cards.total)} of costs count in ${monthLabel(month)}${siteName ? ` at ${siteName}` : ""}, from ${shown.length} ${shown.length === 1 ? "entry" : "entries"}.`;

  return (
    <>
      <PageHeader eyebrow="Money overview" title="Costs" description={headline} />

      {billsLink ? (
        <Link
          href="/app/costs/bills"
          className="flex min-h-11 w-fit items-center text-sm font-medium underline"
        >
          Supplier bills
        </Link>
      ) : null}

      {canWrite ? (
        <PageTabs
          label="Costs"
          current={tab}
          tabs={[
            { id: "month", label: "Costs", href: href({}) },
            { id: "log", label: "Log a cost", href: href({ tab: "log" }) },
            { id: "setup", label: "Set up", href: href({ tab: "setup" }) },
          ]}
        />
      ) : null}

      {tab === "setup" ? (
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
      ) : tab === "log" ? (
        <section aria-labelledby="log-cost" className="flex flex-col gap-3">
          <h2 id="log-cost" className="m-0 type-h3">
            Log a cost
          </h2>
          {noCategories ? (
            seed
          ) : (
            <LogCostForm
              categories={activeCategories.map((c) => ({
                value: c.id,
                label: `${c.name} (${c.kind})`,
              }))}
              overheadCategoryIds={activeCategories
                .filter((c) => c.kind === "overhead")
                .map((c) => c.id)}
              tags={tagOptions(names, sites)}
              billing={billing}
              buying={buying}
              projects={projects}
              today={today}
            />
          )}
        </section>
      ) : noCategories && entries?.length === 0 ? (
        seed
      ) : (
        <>
          <FilterBar
            label="Filter costs"
            filters={filters}
            clearHref={narrowed ? clearHref : undefined}
            extra={
              <nav aria-label="Month" className="flex flex-wrap items-center gap-2">
                {step(addMonths(month, -1), "Previous month")}
                {month !== thisMonth ? step(thisMonth, "This month") : null}
                {step(addMonths(month, 1), "Next month")}
              </nav>
            }
          />
          {entries === null ? (
            <p role="alert" className="m-0">
              {TOO_MANY_ROWS_MESSAGE}
            </p>
          ) : (
            <>
              <CostsOverview
                month={month}
                months={months}
                trend={trend}
                lines={lines}
                cards={cards}
                site={siteName ? { name: siteName, office: site?.office ?? false } : null}
                left={notAtASite(costLines(entries, month, month), filter)}
                waiting={waitingFigure(
                  waiting,
                  new Map(entries.map((e) => [e.id, e])),
                  month,
                  filter,
                )}
                unbilledHref={opens["/app/unbilled"] ? "/app/unbilled" : null}
                categoryName={(id) => categoryName.get(id) ?? "Not found"}
                categoryHref={(id) => href({ category: id })}
                say={say}
              />
              {opens["/app/revenue"] ? (
                filter.categoryId !== null || filter.tag !== null || filter.rebillable !== null ? (
                  <p className="m-0 text-sm text-fg-muted">
                    To see how this fits Money overview, clear every filter but the month and{" "}
                    {say("{site}")}.
                  </p>
                ) : site?.office ? (
                  <p className="m-0 text-sm text-fg-muted">
                    {say("Money overview counts this {office}'s costs in overheads.")}
                  </p>
                ) : (
                  <Suspense
                    key={`${month}|${filter.siteId ?? ""}`}
                    fallback={
                      <p className="m-0 text-sm text-fg-muted">
                        Working out how this fits Money overview…
                      </p>
                    }
                  >
                    <CostFitSection
                      month={month}
                      thisMonth={thisMonth}
                      site={
                        siteName && filter.siteId ? { id: filter.siteId, name: siteName } : null
                      }
                      logged={cards.total}
                    />
                  </Suspense>
                )
              ) : null}
              <CostList
                month={month}
                entries={shown}
                all={entries}
                amountOf={amountOf}
                total={cards.total}
                categoryName={(id) => categoryName.get(id) ?? "Not found"}
                tagLabel={tagLabel}
                projectName={new Map(projects.map((p) => [p.value, p.label]))}
                billing={billing}
                canWrite={canWrite}
                clearHref={narrowed ? clearHref : null}
                logHref={href({ tab: "log" })}
              />
              <CostsBreakdown
                lines={lines}
                categoryName={(id) => categoryName.get(id) ?? "Not found"}
                tagLabel={tagLabel}
                billing={billing}
                overheadHref={
                  opens["/app/revenue/overhead"]
                    ? `/app/revenue/overhead?month=${month.slice(0, 7)}`
                    : null
                }
                say={say}
              />
            </>
          )}
        </>
      )}
    </>
  );
}

export default function Page(props: PageProps<"/app/costs">) {
  return (
    <RouteGate href="/app/costs">
      <Costs searchParams={props.searchParams} />
    </RouteGate>
  );
}
