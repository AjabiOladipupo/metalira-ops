import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { billingOff } from "@/lib/access";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Status, type StatusTone } from "@/components/status";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { createServerSupabase } from "@/lib/supabase/server";
import { canImportStatements } from "@/server/business/collections/statements";
import {
  LINES_PAGE_SIZE,
  loadImportCharges,
  loadImportLines,
  loadStatementAccounts,
  loadStatementImports,
  loadSuspectedDuplicates,
  type ImportSummary,
  type LineStatus,
  type StatementLine,
} from "@/server/business/collections/statements-data";
import { getPageSession } from "@/server/identity/session";

import { BusinessChain } from "../../_shell/business-chain";
import { canOpenPages } from "../../_shell/can-open";
import { RouteGate } from "../../_shell/slots";
import { IgnoreLineForm, ResolveDuplicateForm } from "./_components/line-forms";
import { StatementImport } from "./_components/statement-import";

export const metadata: Metadata = { title: "Bank statements" };

const PATH = "/app/collections/statements";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LINE_STATUS: Record<LineStatus, { label: string; tone: StatusTone }> = {
  new: { label: "Not matched yet", tone: "pending" },
  suspected_duplicate: { label: "Suspected duplicate", tone: "action" },
  matched: { label: "Matched", tone: "done" },
  ignored: { label: "Ignored", tone: "partial" },
};

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function ImportCard({
  imp,
  account,
  selected,
  canReadLines,
}: {
  imp: ImportSummary;
  account: string;
  selected: boolean;
  canReadLines: boolean;
}) {
  return (
    <li
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4 sm:p-5"
      data-testid="statement-import-row"
      aria-label={`${account}, ${formatDate(imp.periodFrom)} to ${formatDate(imp.periodTo)}`}
      aria-current={selected ? "true" : undefined}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="m-0 text-base font-semibold break-words">
            {account} · {formatDate(imp.periodFrom)} to {formatDate(imp.periodTo)}
          </h3>
          <p className="m-0 text-sm text-fg-muted">
            {imp.fileExt.toUpperCase()} imported {formatDateTime(imp.createdAt)} by{" "}
            {imp.importedByName}
          </p>
        </div>
        {imp.suspected > 0 ? (
          <Status tone="action">{imp.suspected} to review</Status>
        ) : (
          <Status tone="done">Imported</Status>
        )}
      </div>
      <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(100%,140px),1fr))] gap-3 text-sm">
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-fg-muted">Lines read</dt>
          <dd className="m-0 font-medium tabular-nums" data-testid="import-lines-read">
            {imp.linesRead}
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-fg-muted">Credits ({imp.creditCount})</dt>
          <dd className="m-0 font-medium tabular-nums" data-testid="import-credits">
            {formatNaira(imp.creditTotalKobo)}
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-fg-muted">Debits ({imp.debitCount})</dt>
          <dd className="m-0 font-medium tabular-nums" data-testid="import-debits">
            {formatNaira(imp.debitTotalKobo)}
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-fg-muted">Added · skipped · held</dt>
          <dd className="m-0 font-medium tabular-nums" data-testid="import-counts">
            {imp.inserted} · {imp.skipped} · {imp.suspected}
          </dd>
        </div>
        {imp.openingBalanceKobo !== null && imp.closingBalanceKobo !== null ? (
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-fg-muted">Opening → closing</dt>
            <dd className="m-0 font-medium tabular-nums">
              {formatNaira(imp.openingBalanceKobo)} → {formatNaira(imp.closingBalanceKobo)}
            </dd>
          </div>
        ) : null}
      </dl>
      {imp.balanceCheck === "failed" && imp.balanceFailedRows.length > 0 ? (
        <p className="m-0 text-sm font-medium" data-testid="import-balance-failed">
          The balances don&apos;t add up on {imp.balanceFailedRows.length}{" "}
          {imp.balanceFailedRows.length === 1 ? "row" : "rows"}: the balance before, less the debit
          or plus the credit, isn&apos;t the balance after (row
          {imp.balanceFailedRows.length === 1 ? "" : "s"}{" "}
          {imp.balanceFailedRows.slice(0, 12).join(", ")}
          {imp.balanceFailedRows.length > 12 ? " and more" : ""}).
        </p>
      ) : imp.balanceCheck === "failed" ? (
        <p className="m-0 text-sm font-medium" data-testid="import-balance-failed">
          The balances don&apos;t add up: opening plus credits less debits isn&apos;t the closing
          balance, or a row was refused.
        </p>
      ) : null}
      {imp.refused > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">
            {imp.refused} {imp.refused === 1 ? "row" : "rows"} refused
          </summary>
          <ul className="m-0 mt-2 flex list-disc flex-col gap-1 pl-5">
            {imp.refusedRows.map((r) => (
              <li key={`${r.row}-${r.column ?? ""}`}>{r.message}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {selected || !canReadLines ? null : (
        <Link
          href={`${PATH}?import=${imp.id}`}
          className="self-start text-sm font-semibold text-signal underline-offset-2 hover:underline"
        >
          See the lines
        </Link>
      )}
    </li>
  );
}

function Amount({ line }: { line: StatementLine }) {
  return (
    <span className="tabular-nums">
      {line.direction === "credit" ? "+" : "−"}
      {formatNaira(line.amountKobo)}
    </span>
  );
}

/** Slice 6.4c: a bank charge waiting is never matched, so it says what it is instead. */
const BANK_CHARGE = { label: "Bank charge", tone: "partial" as StatusTone };

function LinesTable({
  lines,
  canEdit,
  billing,
}: {
  lines: StatementLine[];
  canEdit: boolean;
  billing: boolean;
}) {
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="statement-lines">
      {lines.map((line) => {
        const charge = line.kind === "bank_charge" && line.status === "new";
        const status = charge ? BANK_CHARGE : LINE_STATUS[line.status];
        return (
          <li
            key={line.id}
            className="flex min-w-0 flex-col gap-2 rounded-lg border border-line px-3 py-2.5 sm:flex-row sm:items-start sm:gap-4"
            data-testid="statement-line"
            data-status={line.status}
            data-kind={line.kind}
          >
            <span className="shrink-0 text-xs text-fg-muted tabular-nums sm:w-14 sm:pt-0.5">
              Row {line.position}
            </span>
            <span className="shrink-0 text-sm whitespace-nowrap sm:w-28">
              {formatDate(line.valueDate)}
            </span>
            <span className="min-w-0 flex-1 text-sm break-words" data-testid="line-narration">
              {line.narration || <span className="text-fg-muted">No narration</span>}
              {line.bankReference ? (
                <span className="block text-xs text-fg-muted">Ref {line.bankReference}</span>
              ) : null}
              {line.statusReason ? (
                <span className="block text-xs text-fg-muted">Reason: {line.statusReason}</span>
              ) : null}
            </span>
            <span
              className="shrink-0 text-sm font-medium sm:w-36 sm:text-right"
              data-testid="line-amount"
            >
              <Amount line={line} />
              {line.balanceKobo !== null ? (
                <span className="block text-xs font-normal text-fg-muted">
                  Balance {formatNaira(line.balanceKobo)}
                </span>
              ) : null}
            </span>
            <span className="flex shrink-0 flex-col gap-2 sm:w-44">
              <Status tone={status.tone}>{status.label}</Status>
              {canEdit && line.status === "new" ? (
                <details className="text-sm">
                  <summary className="cursor-pointer font-medium text-signal">Ignore</summary>
                  <div className="mt-2">
                    <IgnoreLineForm lineId={line.id} billing={billing} />
                  </div>
                </details>
              ) : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

async function StatementsPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/collections/statements">["searchParams"];
}) {
  const say = await pageSay();
  const [session, query] = await Promise.all([getPageSession(), searchParams]);
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const canEdit = canImportStatements(access);
  // Slice 12.0: without Clients and billing the page is part of Pay staff.
  const noBilling = billingOff(access);
  const canOpenMoneyIn = (await canOpenPages("/app/collections"))["/app/collections"];
  const supabase = await createServerSupabase();
  const [accounts, imports, duplicates] = await Promise.all([
    loadStatementAccounts(supabase, organisationId),
    loadStatementImports(supabase, organisationId),
    canEdit ? loadSuspectedDuplicates(supabase, organisationId) : Promise.resolve([]),
  ]);
  const accountLabel = new Map(accounts.map((a) => [a.id, a.label]));
  const labelOf = (id: string) => accountLabel.get(id) ?? "A company account";

  const importParam = first(query.import);
  const selected =
    importParam && UUID.test(importParam) ? imports.find((i) => i.id === importParam) : undefined;
  const page = Math.max(1, Math.trunc(Number(first(query.page) ?? "1")) || 1);
  const chargesOnly = first(query.kind) === "bank_charge";
  const [lines, charges] =
    selected && canEdit
      ? await Promise.all([
          loadImportLines(
            supabase,
            organisationId,
            selected.id,
            page,
            chargesOnly ? "bank_charge" : undefined,
          ),
          loadImportCharges(supabase, organisationId, selected.id),
        ])
      : [null, null];
  const pages = lines ? Math.max(1, Math.ceil(lines.total / LINES_PAGE_SIZE)) : 1;
  const linesHref = (p: number) =>
    `${PATH}?import=${selected?.id ?? ""}${chargesOnly ? "&kind=bank_charge" : ""}&page=${p}`;

  return (
    <>
      <BusinessChain current="money_in" />
      {noBilling ? (
        <PageHeader
          back={{ href: "/app/payroll", label: say("Pay {staff}") }}
          eyebrow={say("Pay {staff}")}
          title="Bank statements"
          description="Import the statement you export from your company's own bank, as CSV or Excel. Salaries it shows as paid are marked paid."
        />
      ) : (
        <PageHeader
          back={{ href: "/app/collections", label: "Money in" }}
          eyebrow="Money in"
          title="Bank statements"
          description="Import the statement you export from your company's own bank, as CSV or Excel. Every line is read and kept; nothing is matched to invoices yet."
        />
      )}

      {canEdit ? (
        <section
          aria-labelledby="import-heading"
          className="flex min-w-0 flex-col gap-4 rounded-xl border border-line p-4 sm:p-6"
        >
          <h2 id="import-heading" className="m-0 type-h3">
            Import bank statement
          </h2>
          {accounts.length === 0 ? (
            <p className="m-0 text-sm">
              Add the company&apos;s bank account first, in{" "}
              <Link href="/app/settings/bank-account" className="font-semibold text-signal">
                Settings, Company bank account
              </Link>
              . Statements belong to an account in use or replaced.
            </p>
          ) : (
            <StatementImport accounts={accounts} canOpenMoneyIn={canOpenMoneyIn} />
          )}
        </section>
      ) : (
        <p className="m-0 text-sm text-fg-muted" data-testid="summary-only">
          You see each import&apos;s counts and totals. The owner and Finance import statements and
          read their lines.
        </p>
      )}

      {canEdit && duplicates.length > 0 ? (
        <section aria-labelledby="duplicates-heading" className="flex min-w-0 flex-col gap-3">
          <h2 id="duplicates-heading" className="m-0 type-h3">
            Suspected duplicates ({duplicates.length})
          </h2>
          <p className="m-0 text-sm text-fg-muted">
            Each looks like a line already imported, with the same date, amount and narration but
            another balance or reference. Keep it if it is a second payment; ignore it if it is the
            same one again. Neither is matched until you decide.
          </p>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {duplicates.map(({ line, earlier }) => (
              <li
                key={line.id}
                className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4"
                data-testid="suspected-duplicate"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="type-label text-fg-muted">This line</span>
                    <span className="text-sm font-medium">
                      {formatDate(line.valueDate)} · <Amount line={line} />
                    </span>
                    <span className="text-sm break-words">{line.narration}</span>
                    <span className="text-xs text-fg-muted">
                      Row {line.position}
                      {line.balanceKobo !== null
                        ? ` · balance ${formatNaira(line.balanceKobo)}`
                        : ""}
                      {line.bankReference ? ` · ref ${line.bankReference}` : ""}
                    </span>
                  </div>
                  {earlier ? (
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="type-label text-fg-muted">Already imported</span>
                      <span className="text-sm font-medium">
                        {formatDate(earlier.valueDate)} · <Amount line={earlier} />
                      </span>
                      <span className="text-sm break-words">{earlier.narration}</span>
                      <span className="text-xs text-fg-muted">
                        {earlier.importedAt
                          ? `Imported ${formatDateTime(earlier.importedAt)}`
                          : "Imported earlier"}
                        {earlier.balanceKobo !== null
                          ? ` · balance ${formatNaira(earlier.balanceKobo)}`
                          : ""}
                        {earlier.bankReference ? ` · ref ${earlier.bankReference}` : ""}
                      </span>
                    </div>
                  ) : null}
                </div>
                <ResolveDuplicateForm lineId={line.id} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {selected && lines ? (
        <section aria-labelledby="lines-heading" className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="lines-heading" className="m-0 type-h3">
              Lines of the {formatDate(selected.periodFrom)} to {formatDate(selected.periodTo)}{" "}
              import
            </h2>
            <Link href={PATH} className="text-sm font-semibold text-signal">
              Close
            </Link>
          </div>
          <p className="m-0 text-sm text-fg-muted">
            {chargesOnly
              ? `${lines.total} bank ${lines.total === 1 ? "charge" : "charges"} added by this import.`
              : `${lines.total} ${lines.total === 1 ? "line" : "lines"} added by this import${
                  selected.skipped > 0 ? `; ${selected.skipped} were already imported before` : ""
                }.`}
          </p>
          {charges && charges.count > 0 ? (
            <div
              className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm"
              data-testid="import-bank-charges"
            >
              <span>
                Bank charges ({charges.count}):{" "}
                <span className="font-medium tabular-nums">{formatNaira(charges.totalKobo)}</span>.
                Never matched to {noBilling ? "a payroll file" : "an invoice or a payroll file"}. A
                charge on money coming in is its own debit line, so credits and debits here can each
                be more than your bank&apos;s totals by those charges; the money in and out nets the
                same.
              </span>
              <nav aria-label="Filter the lines" className="flex gap-3">
                {chargesOnly ? (
                  <Link
                    href={`${PATH}?import=${selected.id}`}
                    className="font-semibold text-signal underline-offset-2 hover:underline"
                  >
                    All lines
                  </Link>
                ) : (
                  <Link
                    href={`${PATH}?import=${selected.id}&kind=bank_charge`}
                    className="font-semibold text-signal underline-offset-2 hover:underline"
                  >
                    Bank charges only
                  </Link>
                )}
              </nav>
            </div>
          ) : null}
          {lines.lines.length > 0 ? (
            <LinesTable lines={lines.lines} canEdit={canEdit} billing={!noBilling} />
          ) : (
            <EmptyState
              message="This import added no lines: every line was already imported."
              noAction="Says why an import is empty; nothing to add."
            />
          )}
          {pages > 1 ? (
            <nav aria-label="Statement line pages" className="flex items-center gap-4 text-sm">
              {page > 1 ? <Link href={linesHref(page - 1)}>Previous</Link> : null}
              <span className="text-fg-muted">
                Page {page} of {pages}
              </span>
              {page < pages ? <Link href={linesHref(page + 1)}>Next</Link> : null}
            </nav>
          ) : null}
        </section>
      ) : null}

      <section aria-labelledby="imports-heading" className="flex min-w-0 flex-col gap-3">
        <h2 id="imports-heading" className="m-0 type-h3">
          Imports
        </h2>
        {imports.length === 0 && noBilling ? (
          <EmptyState
            message={
              canEdit
                ? "No statements imported yet. Import the first one above to match your salaries."
                : "No statements imported yet. Ask the owner or Finance to import one."
            }
            noAction="The import form is above for those who may use it; the rest are told who can."
            help="switch-off-parts"
          />
        ) : imports.length === 0 ? (
          <EmptyState
            message={
              canEdit
                ? "No statements imported yet. Import the first one above."
                : "No statements imported yet. Ask the owner or Finance to import one."
            }
            noAction="The import form is above for those who may use it; the rest are told who can."
            help="money-in"
          />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {imports.map((imp) => (
              <ImportCard
                key={imp.id}
                imp={imp}
                account={labelOf(imp.accountId)}
                selected={selected?.id === imp.id}
                canReadLines={canEdit}
              />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/collections/statements">) {
  return (
    <RouteGate href={PATH}>
      <StatementsPage searchParams={searchParams} />
    </RouteGate>
  );
}
