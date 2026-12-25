import { labelInWords } from "@/lib/label-words";
import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { DataTable, type Column } from "@/components/data-table";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { NO_RATE_YET } from "@/lib/billing/waiting-rates";
import { formatBps } from "@/lib/revenue/cost-split";
import { formatDate, lagosToday } from "@/lib/dates";
import { formatQuantity } from "@/lib/materials/stock";
import { formatNaira } from "@/lib/money";
import {
  COST_TAG_LABELS,
  addMonths,
  monthLabel,
  parseMonthParam,
  type Month,
} from "@/lib/revenue/costs";
import {
  LABOUR_TOTAL_PARTIAL_TEXT,
  LABOUR_TOTAL_REASON_TEXT,
  MARGIN_VIEWS,
  MEASURE_LABELS,
  NONE,
  marginRow,
  partsFor,
  type Figure,
  type MarginPart,
  type Measure,
} from "@/lib/revenue/margins";
import { formatMinutes } from "@/lib/timesheets/minutes";
import { APPROVED_DAYS_ONLY, isProvisional, markPay, payReason } from "@/lib/revenue/pay-state";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import {
  loadMargins,
  loadPayStates,
  marginsSeen,
  type MarginNames,
} from "@/server/revenue/margins";

import { RouteGate } from "../../../_shell/slots";
import { FigureCell, NOT_SHOWN, rowName } from "../../_components/figures";

export const metadata: Metadata = { title: "Money overview" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const amount = (p: MarginPart) => {
  if (p.ref.kind === "unpriced") return p.ref.waitingDays > 0 ? NO_RATE_YET : "Not billed";
  return p.amountKobo === null ? NOT_SHOWN : formatNaira(p.amountKobo);
};

interface StatementLine {
  key: string;
  label: string;
  figure: Figure;
  marked: boolean;
  total: boolean;
}

/** One measure's lines, as a table: what is behind its figure. */
async function LinesTable({
  measure,
  parts,
  names,
}: {
  measure: Measure;
  parts: MarginPart[];
  names: MarginNames;
}) {
  const say = await pageSay();
  const site = (p: MarginPart) =>
    p.siteId === null ? say("No {site}") : (names.sites.get(p.siteId)?.name ?? "Not found");
  const amountColumn: Column<MarginPart> = {
    key: "amount",
    header: "Amount",
    kind: "money",
    cell: (p) => (
      <span className="inline-flex flex-col items-end leading-tight">
        <span>{amount(p)}</span>
        {measure === "labour" || measure === "overhead" ? (
          <span className="type-caption text-fg-muted">
            {p.amountKobo === null ? "" : p.estimate ? "Estimate" : "Actual"}
          </span>
        ) : null}
      </span>
    ),
  };
  const what = (p: MarginPart): React.ReactNode => {
    const ref = p.ref;
    switch (ref.kind) {
      case "revenue":
        return (
          <span className="inline-flex flex-col">
            <Link href={`/app/invoices/${ref.invoiceId}`}>
              {ref.source === "credit_note"
                ? `Credit note${ref.creditNoteNumber ? ` ${ref.creditNoteNumber}` : ""} on ${ref.invoiceNumber ?? "invoice"}`
                : (ref.invoiceNumber ?? "Invoice")}
            </Link>
            <span className="type-caption text-fg-muted">{ref.description}</span>
          </span>
        );
      case "labour":
        return (
          <span className="inline-flex flex-col">
            <span>{names.workers.get(ref.workerId) ?? "Not found"}</span>
            <span className="type-caption text-fg-muted">
              {formatMinutes(ref.minutes)} approved, pay period from {formatDate(ref.periodStart)}
              {ref.splitBps === undefined
                ? ""
                : `. ${formatBps(ref.splitBps)} of their cost that month, by their cost split`}
            </span>
          </span>
        );
      case "labour_total":
        return (
          <span className="inline-flex flex-col">
            <span>{ref.bucket === "site" ? say("{Site} total") : say("Days with no {site}")}</span>
            {ref.reason ? (
              <span className="type-caption text-fg-muted">
                {LABOUR_TOTAL_REASON_TEXT[ref.reason]}
              </span>
            ) : null}
            {ref.partial ? (
              <span className="type-caption text-fg-muted" data-testid="labour-total-partial">
                {LABOUR_TOTAL_PARTIAL_TEXT}
              </span>
            ) : null}
          </span>
        );
      case "unpriced": {
        const { waitingDays, writtenOffDays, calendar } = ref;
        const what = calendar ? "calendar" : "approved";
        return (
          <span className="inline-flex flex-col">
            <Link href={`/app/clients/${p.clientId}/contracts/${p.contractId}?tab=rates`}>
              {names.contracts.get(p.contractId ?? "")?.name ?? "Contract"}
            </Link>
            <span className="type-caption text-fg-muted">
              {[
                waitingDays > 0 &&
                  `${waitingDays} ${what} ${waitingDays === 1 ? "day" : "days"} with no rate agreed`,
                writtenOffDays > 0 &&
                  `${writtenOffDays} ${writtenOffDays === 1 ? "day" : "days"} that won't be billed`,
              ]
                .filter(Boolean)
                .join(", ")}
            </span>
          </span>
        );
      }
      case "labour_hidden":
        return "Pay is not shown to your role";
      case "cost":
        return (
          <span className="inline-flex flex-col">
            <Link href={`/app/costs?month=${p.month.slice(0, 7)}`}>
              {names.costs.get(ref.entryId) ?? "Cost"}
            </Link>
            <span className="type-caption text-fg-muted">
              {names.categories.get(ref.categoryId) ?? "Not found"} ·{" "}
              {labelInWords(COST_TAG_LABELS[ref.tagKind], say)}
              {ref.entryId !== ref.originalId ? " · reversal" : ""}
            </span>
          </span>
        );
      case "materials": {
        const item = names.items.get(ref.itemId);
        const qty = formatQuantity(ref.qtyMilli < 0n ? -ref.qtyMilli : ref.qtyMilli);
        return (
          <span className="inline-flex flex-col">
            <span>
              {ref.movementKind === "issue" ? "Issued" : "Returned"} {qty} {item?.unit ?? ""}{" "}
              {item?.name ?? "Not found"}
            </span>
            <span className="type-caption text-fg-muted">
              {formatDate(ref.date)} · {names.stores.get(ref.storeId) ?? "Not found"}
            </span>
          </span>
        );
      }
      case "overhead": {
        const text = ref.shared
          ? ref.reason === "office_pay_hidden"
            ? say("Share not shown: {office} pay is hidden from your role")
            : ref.reason === "basis_hidden"
              ? "Share not shown: shared on a basis your role can't see"
              : "Share of the month's overhead"
          : say("Overhead no {site} took this month");
        // 7.7 review L2: office pay in the pool that leaves correction pay out, as a site total.
        return ref.partial ? (
          <span className="inline-flex flex-col">
            <span>{text}</span>
            <span className="type-caption text-fg-muted" data-testid="overhead-partial">
              {say("{Office} {staff|adj} pay: ")}
              {LABOUR_TOTAL_PARTIAL_TEXT.toLowerCase()}
            </span>
          </span>
        ) : (
          text
        );
      }
    }
  };
  const columns: Column<MarginPart>[] = [
    { key: "what", header: "Line", cell: what },
    { key: "site", header: say("{Site}"), cell: site },
    amountColumn,
  ];
  return (
    <section aria-label={MEASURE_LABELS[measure]} className="flex min-w-0 flex-col gap-3">
      <h2 className="m-0 type-h3">{MEASURE_LABELS[measure]}</h2>
      {parts.length > 0 ? (
        <DataTable
          caption={`${MEASURE_LABELS[measure]} lines`}
          columns={columns}
          rows={parts}
          getRowId={(p) => p.ref.key}
          maxHeight="32rem"
        />
      ) : (
        <p className="m-0 text-sm text-fg-muted">None this month.</p>
      )}
    </section>
  );
}

/**
 * One row's P&L for a month (slice 7.5): a site's (the done-when's site P&L), a client's, a
 * contract's, or the whole company's month, then the lines behind every figure.
 */
async function Pnl({
  params,
  searchParams,
}: {
  params: PageProps<"/app/revenue/[view]/[id]">["params"];
  searchParams: PageProps<"/app/revenue/[view]/[id]">["searchParams"];
}) {
  const [{ view: rawView, id }, query] = await Promise.all([params, searchParams]);
  const view = MARGIN_VIEWS.find((v) => v === rawView);
  if (!view) notFound();
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const thisMonth = `${lagosToday().slice(0, 7)}-01`;
  let month: Month;
  let key: string;
  if (view === "month") {
    const m = parseMonthParam(id);
    if (!m) notFound();
    month = m;
    key = m;
  } else {
    if (id !== NONE && !UUID.test(id)) notFound();
    month = parseMonthParam(first(query.month)) ?? thisMonth;
    key = id;
  }
  const supabase = await createServerSupabase();
  const result = await loadMargins(
    supabase,
    organisationId,
    { from: month, to: month },
    marginsSeen(access),
  );
  const parts = partsFor(result.parts, view, key, month);
  const pay = (await loadPayStates(supabase, organisationId, result, access, thisMonth)).get(month);
  const row = markPay(marginRow(key, parts, result.hidden, view !== "month"), pay);
  const payNote =
    pay && (payReason(pay) ?? (pay.waiting === "unknown" ? APPROVED_DAYS_ONLY : null));
  const say = await pageSay();
  const name = rowName(view, key, result.names, say);
  const statement: StatementLine[] = [
    { key: "revenue", label: "Revenue", figure: row.figures.revenue, marked: false, total: false },
    {
      key: "labour",
      label: "Loaded labour",
      figure: row.figures.labour,
      marked: true,
      total: false,
    },
    { key: "lm", label: "Labour margin", figure: row.labourMargin, marked: true, total: true },
    { key: "costs", label: "Direct costs", figure: row.figures.costs, marked: false, total: false },
    {
      key: "materials",
      label: "Materials issued",
      figure: row.figures.materials,
      marked: false,
      total: false,
    },
    {
      key: "cm",
      label: "Contribution margin",
      figure: row.contributionMargin,
      marked: true,
      total: true,
    },
    {
      key: "overhead",
      label: "Overhead share",
      figure: row.figures.overhead,
      marked: true,
      total: false,
    },
    { key: "tm", label: "True margin", figure: row.trueMargin, marked: true, total: true },
  ];
  const statementColumns: Column<StatementLine>[] = [
    {
      key: "label",
      header: "",
      cell: (l) => (l.total ? <strong>{l.label}</strong> : l.label),
    },
    {
      key: "amount",
      header: monthLabel(month),
      kind: "money",
      cell: (l) => <FigureCell figure={l.figure} marked={l.marked} />,
    },
  ];
  const back =
    view === "month"
      ? `/app/revenue?month=${month.slice(0, 7)}`
      : `/app/revenue?month=${month.slice(0, 7)}&view=${view}`;
  const here = (m: Month) =>
    view === "month"
      ? `/app/revenue/month/${m.slice(0, 7)}`
      : `/app/revenue/${view}/${key}?month=${m.slice(0, 7)}`;
  const title = view === "site" && key !== NONE ? `${name} P&L` : name;

  return (
    <>
      <PageHeader
        back={{ href: back, label: "Money overview" }}
        eyebrow="Money overview"
        title={title}
        description={`${monthLabel(month)}: posted invoices less labour, logged costs, materials and the overhead share.`}
        actions={
          <nav aria-label="Month" className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={here(addMonths(month, -1))}>Previous month</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={here(addMonths(month, 1))}>Next month</Link>
            </Button>
          </nav>
        }
      />
      <DataTable
        caption={`P&L, ${monthLabel(month)}`}
        columns={statementColumns}
        rows={statement}
        getRowId={(l) => l.key}
      />
      {payNote ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="pay-note">
          {pay && isProvisional(pay) ? "Estimate: " : ""}
          {payNote}
        </p>
      ) : null}
      {parts.length === 0 ? (
        <EmptyState
          message={`Nothing here in ${monthLabel(month)}.`}
          noAction="A month with no figures; the month buttons above are the way on."
        />
      ) : (
        (["revenue", "labour", "costs", "materials", "overhead"] as const)
          .filter((m) => !result.hidden.has(m))
          .map((m) => (
            <LinesTable
              key={m}
              measure={m}
              parts={parts.filter((p) => p.measure === m)}
              names={result.names}
            />
          ))
      )}
    </>
  );
}

export default function Page(props: PageProps<"/app/revenue/[view]/[id]">) {
  return (
    <RouteGate href="/app/revenue/[view]/[id]">
      <Pnl params={props.params} searchParams={props.searchParams} />
    </RouteGate>
  );
}
