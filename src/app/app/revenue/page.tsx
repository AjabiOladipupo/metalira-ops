import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { DataTable } from "@/components/data-table";
import { FilterBar, type DashboardFilter } from "@/components/dashboard/filter-bar";
import { EmptyState } from "@/components/empty-state";
import { KpiTile } from "@/components/kpi-tile";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { lagosToday } from "@/lib/dates";
import { labelInWords } from "@/lib/label-words";
import { findNavItem, navItemInWords } from "@/lib/nav";
import { addMonths, monthLabel, parseMonthParam, type Month } from "@/lib/revenue/costs";
import {
  MARGIN_VIEW_LABELS,
  NONE,
  trendMonths,
  type Figure,
  type MarginView,
} from "@/lib/revenue/margins";
import { buildOverview, overviewSentence, type Overview } from "@/lib/revenue/overview";
import { createServerSupabase } from "@/lib/supabase/server";
import type { Say } from "@/lib/words";
import { pageSay } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";
import {
  loadMargins,
  loadPayStates,
  marginNotes,
  marginsSeen,
  type MarginNames,
} from "@/server/revenue/margins";

import { canOpenPages } from "../_shell/can-open";
import { RouteGate } from "../_shell/slots";
import { figureText, marginColumns, markText, rowHref } from "./_components/figures";
import { MarginNotes, MoneyOverview, siteLabels, type TableView } from "./_components/overview";

export const metadata: Metadata = { title: "Money overview" };

const TABLE_VIEWS = ["site", "client", "contract"] as const satisfies readonly MarginView[];

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function viewOf(value: string | undefined): TableView {
  return TABLE_VIEWS.find((v) => v === value) ?? "site";
}

/** The months offered: the next one, and two years back; the chosen one even when it is further. */
function monthOptions(thisMonth: Month, chosen: Month): Month[] {
  const months = Array.from({ length: 26 }, (_, i) => addMonths(thisMonth, 1 - i));
  return months.includes(chosen)
    ? months
    : [...months, chosen].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
}

/**
 * Money overview (slice 13.4, docs/PHASE_13.md "What 13.4 built"; the figures are slice 7.5's
 * margins): what is left over of what was billed once wages and other costs are taken off, by
 * month and by site, client or contract, with the labour, contribution and true margins under
 * "Show full breakdown". Each figure only as the role sees its source ("Not shown" otherwise);
 * each row opens its P&L with the lines behind every figure.
 */
async function Revenue({
  searchParams,
}: {
  searchParams: PageProps<"/app/revenue">["searchParams"];
}) {
  const say = await pageSay();
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const thisMonth = `${lagosToday().slice(0, 7)}-01`;
  const query = await searchParams;
  const month = parseMonthParam(first(query.month)) ?? thisMonth;
  const view = viewOf(first(query.view));
  const months = trendMonths(month);
  const result = await loadMargins(
    supabase,
    organisationId,
    { from: months[0] ?? month, to: month },
    marginsSeen(access),
  );
  const { names, hidden } = result;

  // Filters only narrow, and only to a client or a client's site the person can read: anything
  // else in the address is ignored.
  const askedClient = first(query.client);
  const clientId = askedClient && names.clients.has(askedClient) ? askedClient : null;
  const labels = siteLabels(names);
  const sites = [...names.sites]
    .filter(([, s]) => !s.office && (clientId === null || s.clientId === clientId))
    .map(([id]) => ({ id, label: labels.get(id) ?? "Not found" }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const askedSite = first(query.site);
  const siteId = sites.find((s) => s.id === askedSite)?.id ?? null;
  const filter = { siteId, clientId };

  const pay = await loadPayStates(supabase, organisationId, result, access, thisMonth);
  const overview = buildOverview({
    parts: result.parts,
    hidden,
    months,
    month,
    view,
    filter,
    pay,
  });
  const href = (to: {
    month?: Month;
    view?: TableView;
    site?: string | null;
    client?: string | null;
  }) => {
    const p = new URLSearchParams({
      month: (to.month ?? month).slice(0, 7),
      view: to.view ?? view,
    });
    const client = to.client === undefined ? clientId : to.client;
    const site = to.site === undefined ? siteId : to.site;
    if (client) p.set("client", client);
    // A site stays chosen only while it is the chosen client's.
    if (site && (!client || names.sites.get(site)?.clientId === client)) p.set("site", site);
    return `/app/revenue?${p.toString()}`;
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
        href: href({ month: m }),
      })),
    },
    {
      id: "site",
      label: say("{Site}"),
      value: siteId ?? "",
      on: siteId !== null,
      options: [
        { value: "", label: say("All {sites}"), href: href({ site: null }) },
        ...sites.map((s) => ({ value: s.id, label: s.label, href: href({ site: s.id }) })),
      ],
    },
    {
      id: "client",
      label: "Client",
      value: clientId ?? "",
      on: clientId !== null,
      options: [
        { value: "", label: "All clients", href: href({ client: null }) },
        ...[...names.clients]
          .sort((a, b) => a[1].localeCompare(b[1]))
          .map(([id, name]) => ({ value: id, label: name, href: href({ client: id }) })),
      ],
    },
    {
      id: "view",
      label: "Group",
      value: view,
      on: false,
      options: TABLE_VIEWS.map((v) => ({
        value: v,
        label: labelInWords(MARGIN_VIEW_LABELS[v], say),
        href: href({ view: v }),
      })),
    },
  ];
  const nothing = result.parts.length === 0;
  const notes = marginNotes(result);
  const opens = await canOpenPages("/app/invoices", "/app/costs");
  const step = (m: Month, text: string) => (
    <Button asChild variant="outline" size="sm" className="rounded-full max-sm:h-11 max-sm:px-4">
      <Link href={href({ month: m })} scroll={false}>
        {text}
      </Link>
    </Button>
  );

  return (
    <>
      <PageHeader
        title={findNavItem("/app/revenue").label}
        description={overviewSentence({
          overview,
          hidden,
          siteName: siteId ? (labels.get(siteId) ?? null) : null,
          clientName: clientId ? (names.clients.get(clientId) ?? null) : null,
          nameOfSite: (id) => labels.get(id) ?? "Not found",
          say,
        })}
      />
      <FilterBar
        label="Filter the money overview"
        filters={filters}
        clearHref={siteId || clientId ? href({ site: null, client: null }) : undefined}
        extra={
          <nav aria-label="Month" className="flex flex-wrap items-center gap-2">
            {step(addMonths(month, -1), "Previous month")}
            {month !== thisMonth ? step(thisMonth, "This month") : null}
            {step(addMonths(month, 1), "Next month")}
          </nav>
        }
      />
      {nothing ? (
        <>
          {/* What isn't shown, and people whose pay couldn't be worked out, matter most here. */}
          {notes.length > 0 ? (
            <MarginNotes>
              {notes.map((n) => (
                <li key={n.id}>{n.text}</li>
              ))}
            </MarginNotes>
          ) : null}
          <EmptyState
            message={navItemInWords(findNavItem("/app/revenue"), say).empty}
            action={
              opens["/app/invoices"] ? (
                <Button asChild className="h-11 rounded-lg px-5">
                  <Link href="/app/invoices">Open invoices</Link>
                </Button>
              ) : undefined
            }
            noAction="Roles that can't open Invoices see the sentence only."
            help="bill-approved-work"
          />
        </>
      ) : (
        <>
          <MoneyOverview
            overview={overview}
            view={view}
            names={names}
            hidden={hidden}
            filtered={siteId ? "site" : clientId ? "client" : null}
            notes={notes}
            say={say}
            noSiteHref={rowHref(siteId ? "site" : "client", NONE, month)}
          />
          <p className="m-0 text-sm text-fg-muted">
            Billed is posted invoices less credit notes, before VAT, in the month the invoice period
            ends. Wages are what your people cost you: an estimate until the month is over, every
            day is approved and the pay is released. Other costs are{" "}
            {opens["/app/costs"] ? <Link href="/app/costs">the costs you log</Link> : "costs"},
            materials from your stores and a share of overheads.
          </p>
          <Breakdown
            overview={overview}
            view={view}
            names={names}
            say={say}
            // `full=1` in a link opens it, so a link can point straight at the tables.
            open={first(query.full) === "1"}
          />
        </>
      )}
    </>
  );
}

/** Slice 7.5's tables as they were: every measure and the three margins, closed until asked for. */
function Breakdown({
  overview,
  view,
  names,
  say,
  open,
}: {
  overview: Overview;
  view: TableView;
  names: MarginNames;
  say: Say;
  open: boolean;
}) {
  const { month } = overview;
  const { total, rows, trend } = overview.margins;
  const by = labelInWords(MARGIN_VIEW_LABELS[view], say).toLowerCase();
  const tiles = [
    ["Revenue", total.figures.revenue, false],
    ["Labour margin", total.labourMargin, true],
    ["Contribution margin", total.contributionMargin, true],
    ["True margin", total.trueMargin, true],
  ] as const;
  // One size for the four, so a long amount never breaks in the middle.
  const longest = Math.max(...tiles.map(([, f]) => figureText(f).length));
  const mark = (f: Figure) => (f.kobo === null ? undefined : markText(f));
  return (
    <details
      open={open}
      id="full-breakdown"
      data-testid="full-breakdown"
      data-no-fx=""
      className="group/full min-w-0 rounded-lg border border-line bg-background"
    >
      <summary className="cursor-pointer px-4 py-3.5 font-semibold">Show full breakdown</summary>
      <div className="flex min-w-0 flex-col gap-6 border-t border-line p-4">
        <div
          className="grid min-w-0 grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-4"
          data-testid="margins-kpis"
        >
          {tiles.map(([label, f, marked]) => (
            <KpiTile
              key={label}
              className="min-w-0"
              fit={longest}
              label={label}
              value={figureText(f)}
              note={marked ? mark(f) : undefined}
              variant="plain"
            />
          ))}
        </div>
        {rows.length > 0 ? (
          <DataTable
            caption={`Margins ${by}`}
            columns={marginColumns(view, month, names, say)}
            rows={rows}
            getRowId={(r) => r.key}
          />
        ) : null}
        <section aria-labelledby="trend-heading" className="flex min-w-0 flex-col gap-3">
          <h2 id="trend-heading" className="m-0 type-h3">
            6 months to {monthLabel(month)}
          </h2>
          <DataTable
            caption="Margins by month"
            columns={marginColumns("month", month, names, say)}
            rows={trend}
            getRowId={(r) => r.key}
          />
        </section>
        <p className="m-0 text-sm text-fg-muted">
          Labour margin is revenue less loaded labour. Contribution margin also takes off direct
          costs and materials. True margin takes off the overhead share too, and is what is left
          over. Labour is Actual once the month is over, every day is approved and its pay is
          released, else an Estimate.{" "}
          <Link href={`/app/revenue/overhead?month=${month.slice(0, 7)}`}>Overhead</Link> is shared
          by the overhead rules.
        </p>
      </div>
    </details>
  );
}

export default function Page(props: PageProps<"/app/revenue">) {
  return (
    <RouteGate href="/app/revenue">
      <Revenue searchParams={props.searchParams} />
    </RouteGate>
  );
}
