import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { DataTable } from "@/components/data-table";
import { EmptyState } from "@/components/empty-state";
import { KpiTile } from "@/components/kpi-tile";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { lagosToday } from "@/lib/dates";
import { findNavItem } from "@/lib/nav";
import { addMonths, monthLabel, parseMonthParam, type Month } from "@/lib/revenue/costs";
import {
  LABOUR_TOTAL_PARTIAL_TEXT,
  MARGIN_VIEW_LABELS,
  marginRow,
  summarise,
  trendMonths,
  type MarginView,
} from "@/lib/revenue/margins";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMargins, marginsSeen, type MarginsResult } from "@/server/revenue/margins";

import { RouteGate } from "../_shell/slots";
import { figureText, marginColumns, markText } from "./_components/figures";

export const metadata: Metadata = { title: "Revenue" };

const TABLE_VIEWS = ["site", "client", "contract"] as const satisfies readonly MarginView[];
type TableView = (typeof TABLE_VIEWS)[number];

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function viewOf(value: string | undefined): TableView {
  return TABLE_VIEWS.find((v) => v === value) ?? "site";
}

/**
 * Margins (slice 7.5; docs/PHASE_7.md "What 7.5 built"): one month's revenue, loaded labour,
 * direct costs, materials and overhead share, with the labour, contribution and true margins by
 * site, client or contract, and the 6 months to it. Each figure only as the role sees its source
 * ("Not shown" otherwise); each row opens its P&L with the lines behind every figure.
 */
async function Revenue({
  searchParams,
}: {
  searchParams: PageProps<"/app/revenue">["searchParams"];
}) {
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const thisMonth = `${lagosToday().slice(0, 7)}-01`;
  const query = await searchParams;
  const month = parseMonthParam(first(query.month)) ?? thisMonth;
  const view = viewOf(first(query.view));
  const trend = trendMonths(month);
  const result = await loadMargins(
    supabase,
    organisationId,
    { from: trend[0] ?? month, to: month },
    marginsSeen(access),
  );
  const monthParts = result.parts.filter((p) => p.month === month);
  const total = marginRow(month, monthParts, result.hidden);
  const rows = summarise(monthParts, view, result.hidden);
  const trendRows = trend.map((m) =>
    marginRow(
      m,
      result.parts.filter((p) => p.month === m),
      result.hidden,
    ),
  );
  const href = (to: { month?: Month; view?: TableView }) =>
    `/app/revenue?${new URLSearchParams({
      month: (to.month ?? month).slice(0, 7),
      view: to.view ?? view,
    }).toString()}`;
  const nothing = result.parts.length === 0;
  // Tiles never push the page sideways at 390px: values wrap inside their tile.
  const tile = "min-w-0 [overflow-wrap:anywhere]";
  const mark = (f: typeof total.trueMargin) => (f.kobo === null ? undefined : markText(f));

  return (
    <>
      <PageHeader
        title="Revenue"
        description={`${monthLabel(month)}: true margin ${figureText(total.trueMargin)}${total.trueMargin.kobo === null ? "" : ` (${markText(total.trueMargin).toLowerCase()})`}.`}
        actions={
          <nav aria-label="Month" className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={href({ month: addMonths(month, -1) })}>Previous month</Link>
            </Button>
            {month !== thisMonth ? (
              <Button asChild variant="outline" size="sm">
                <Link href={href({ month: thisMonth })}>This month</Link>
              </Button>
            ) : null}
            <Button asChild variant="outline" size="sm">
              <Link href={href({ month: addMonths(month, 1) })}>Next month</Link>
            </Button>
          </nav>
        }
      />
      <div
        className="grid min-w-0 grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4"
        data-testid="margins-kpis"
      >
        <KpiTile
          className={tile}
          label="Revenue"
          value={figureText(total.figures.revenue)}
          variant="filled"
        />
        <KpiTile
          className={tile}
          label="Labour margin"
          value={figureText(total.labourMargin)}
          note={mark(total.labourMargin)}
          variant="filled"
        />
        <KpiTile
          className={tile}
          label="Contribution margin"
          value={figureText(total.contributionMargin)}
          note={mark(total.contributionMargin)}
          variant="filled"
        />
        <KpiTile
          className={tile}
          label="True margin"
          value={figureText(total.trueMargin)}
          note={mark(total.trueMargin)}
          variant="filled"
        />
      </div>
      <Notes result={result} />
      {nothing ? (
        <EmptyState message={findNavItem("/app/revenue").empty} />
      ) : (
        <section aria-label="Margins this month" className="flex min-w-0 flex-col gap-3">
          <nav aria-label="Group by" className="flex flex-wrap gap-2">
            {TABLE_VIEWS.map((v) => (
              <Button key={v} asChild variant={v === view ? "default" : "outline"} size="sm">
                <Link href={href({ view: v })} aria-current={v === view ? "page" : undefined}>
                  {MARGIN_VIEW_LABELS[v]}
                </Link>
              </Button>
            ))}
          </nav>
          {rows.length > 0 ? (
            <DataTable
              caption={`Margins ${MARGIN_VIEW_LABELS[view].toLowerCase()}`}
              columns={marginColumns(view, month, result.names)}
              rows={rows}
              getRowId={(r) => r.key}
            />
          ) : (
            <EmptyState message={`Nothing in ${monthLabel(month)} yet.`} />
          )}
        </section>
      )}
      <section aria-labelledby="trend-heading" className="flex min-w-0 flex-col gap-3">
        <h2 id="trend-heading" className="m-0 type-h3">
          6 months to {monthLabel(month)}
        </h2>
        <DataTable
          caption="Margins by month"
          columns={marginColumns("month", month, result.names)}
          rows={trendRows}
          getRowId={(r) => r.key}
        />
      </section>
      <p className="m-0 text-sm text-fg-muted">
        Revenue is posted invoices less credit notes, before VAT, in the month the invoice period
        ends. Labour is Actual once its pay run is released, else an Estimate.{" "}
        <Link href={`/app/revenue/overhead?month=${month.slice(0, 7)}`}>Overhead</Link> is shared by
        the overhead rules.
      </p>
    </>
  );
}

/** Why some figures are "Not shown" or may be short. */
function Notes({ result }: { result: MarginsResult }) {
  const notes: { id: string; text: string }[] = [];
  const { seen } = result;
  if (!seen.revenue) {
    notes.push({
      id: "revenue",
      text: "Invoices are hidden for your role, so revenue and the margins are not shown.",
    });
  }
  if (seen.labour === "none") {
    notes.push({
      id: "labour",
      text: "Pay is not shown to your role, so labour, overhead and the margins after them are not shown.",
    });
  } else if (seen.labour === "totals") {
    notes.push({
      id: "labour",
      text: "Labour shows only as a site's total of 3 or more people's released pay, when no one person is more than half of it. Other sites, office staff and pay not yet released are not shown.",
    });
    if (result.parts.some((p) => p.ref.kind === "labour_total" && p.ref.partial)) {
      notes.push({ id: "partial", text: `${LABOUR_TOTAL_PARTIAL_TEXT}.` });
    }
  }
  if (!seen.costs) {
    notes.push({
      id: "costs",
      text: "Costs are hidden for your role, so direct costs, overhead and the margins after them are not shown.",
    });
  }
  if (!seen.materials) {
    notes.push({
      id: "materials",
      text: "Stores are hidden for your role, so materials and the margins after them are not shown.",
    });
  }
  if (result.unpricedWorkers > 0) {
    notes.push({
      id: "unpriced",
      text: `${result.unpricedWorkers} ${result.unpricedWorkers === 1 ? "person's" : "people's"} open pay couldn't be estimated, so labour may be short.`,
    });
  }
  if (notes.length === 0) return null;
  return (
    <ul
      className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-fg-muted"
      data-testid="margins-notes"
    >
      {notes.map((n) => (
        <li key={n.id}>{n.text}</li>
      ))}
    </ul>
  );
}

export default function Page(props: PageProps<"/app/revenue">) {
  return (
    <RouteGate href="/app/revenue">
      <Revenue searchParams={props.searchParams} />
    </RouteGate>
  );
}
