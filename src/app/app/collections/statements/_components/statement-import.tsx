"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { importNextStep } from "@/lib/billing/chain";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import {
  STATEMENTS_BUCKET,
  STATEMENT_ACCEPT,
  STATEMENT_TYPE_HINT,
  checkChosenStatement,
} from "@/lib/billing/statement-files";
import {
  columnLetter,
  headerCells,
  type AmountMode,
  type StatementColumnMap,
} from "@/lib/billing/statement-format";
import { createBrowserSupabase } from "@/lib/supabase/client";
import {
  importStatementAction,
  previewStatementAction,
  readStatementAction,
  startStatementUploadAction,
} from "@/server/business/collections/statement-actions";
import type {
  ImportedStatement,
  StatementFileView,
  StatementPreview,
} from "@/server/business/collections/statements";

type Upload = { accountId: string; importId: string; fileExt: "csv" | "xlsx" };

type Phase =
  | { kind: "idle" }
  | { kind: "uploading" }
  | { kind: "reading" }
  | { kind: "mapping" }
  | { kind: "checking" }
  | { kind: "confirm"; preview: StatementPreview }
  | { kind: "importing"; preview: StatementPreview }
  | { kind: "done"; imported: ImportedStatement };

/** A column map being edited: columns as select values ("" for none). */
interface Draft {
  headerRow: number;
  dateColumn: string;
  dateOrder: "dmy" | "mdy";
  narrationColumn: string;
  mode: AmountMode;
  /** Signed amounts only: which sign a credit has. */
  creditSign: "positive" | "negative";
  creditColumn: string;
  debitColumn: string;
  amountColumn: string;
  drcrColumn: string;
  balanceColumn: string;
  /** Slice 6.4b: the balance before each row, for layouts that show it. */
  balanceBeforeColumn: string;
  referenceColumn: string;
}

function draftOf(map: StatementColumnMap | null): Draft {
  const s = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));
  if (!map) {
    return {
      headerRow: 1,
      dateColumn: "",
      dateOrder: "dmy",
      narrationColumn: "",
      mode: "split",
      creditSign: "positive",
      creditColumn: "",
      debitColumn: "",
      amountColumn: "",
      drcrColumn: "",
      balanceColumn: "",
      balanceBeforeColumn: "",
      referenceColumn: "",
    };
  }
  return {
    headerRow: map.headerRow,
    dateColumn: s(map.dateColumn),
    dateOrder: map.dateOrder,
    narrationColumn: s(map.narrationColumn),
    mode: map.amount.mode,
    creditSign: map.amount.mode === "signed" ? (map.amount.creditSign ?? "positive") : "positive",
    creditColumn: map.amount.mode === "split" ? s(map.amount.creditColumn) : "",
    debitColumn: map.amount.mode === "split" ? s(map.amount.debitColumn) : "",
    amountColumn: map.amount.mode !== "split" ? s(map.amount.amountColumn) : "",
    drcrColumn: map.amount.mode === "drcr" ? s(map.amount.drcrColumn) : "",
    balanceColumn: s(map.balanceColumn),
    balanceBeforeColumn: s(map.balanceBeforeColumn),
    referenceColumn: s(map.referenceColumn),
  };
}

/** The draft as a column map, or the first thing still to choose. */
function mapOf(
  draft: Draft,
  rows: string[][],
): { ok: true; map: StatementColumnMap } | { ok: false; message: string } {
  const need = (value: string, what: string) => {
    if (value === "") throw new Error(`Choose the ${what} column.`);
    return Number(value);
  };
  try {
    const amount: StatementColumnMap["amount"] =
      draft.mode === "split"
        ? {
            mode: "split",
            creditColumn: need(draft.creditColumn, "credit"),
            debitColumn: need(draft.debitColumn, "debit"),
          }
        : draft.mode === "signed"
          ? {
              mode: "signed",
              amountColumn: need(draft.amountColumn, "amount"),
              ...(draft.creditSign === "negative" ? { creditSign: "negative" as const } : {}),
            }
          : {
              mode: "drcr",
              amountColumn: need(draft.amountColumn, "amount"),
              drcrColumn: need(draft.drcrColumn, "DR/CR"),
            };
    const map: StatementColumnMap = {
      version: 1,
      headerRow: draft.headerRow,
      dateColumn: need(draft.dateColumn, "date"),
      dateOrder: draft.dateOrder,
      narrationColumn: need(draft.narrationColumn, "narration"),
      amount,
      balanceColumn: draft.balanceColumn === "" ? null : Number(draft.balanceColumn),
      ...(draft.balanceColumn !== "" && draft.balanceBeforeColumn !== ""
        ? { balanceBeforeColumn: Number(draft.balanceBeforeColumn) }
        : {}),
      referenceColumn: draft.referenceColumn === "" ? null : Number(draft.referenceColumn),
      headers: headerCells(rows, draft.headerRow),
    };
    return { ok: true, map };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Map the columns." };
  }
}

function Stat({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className="m-0 font-medium break-words tabular-nums" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-NG")} ${n === 1 ? one : many}`;

function PreviewCard({ preview }: { preview: StatementPreview }) {
  return (
    <section
      aria-label="What will be imported"
      data-testid="statement-preview"
      className="flex min-w-0 flex-col gap-4 rounded-xl border border-foreground bg-surface p-4"
    >
      <p className="m-0 text-sm font-semibold" data-testid="statement-preview-summary">
        {plural(preview.linesRead, "line")} read for {preview.account}
        {preview.periodFrom && preview.periodTo
          ? `, ${formatDate(preview.periodFrom)} to ${formatDate(preview.periodTo)}`
          : ""}
        . {plural(preview.toAdd, "line")} to add.
      </p>
      <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-4 text-sm">
        <Stat
          label={`Credits (${preview.credits.count})`}
          value={preview.credits.total}
          testId="preview-credits"
        />
        <Stat
          label={`Debits (${preview.debits.count})`}
          value={preview.debits.total}
          testId="preview-debits"
        />
        {preview.charges.count > 0 ? (
          <Stat
            label={`Bank charges (${preview.charges.count}), in debits`}
            value={preview.charges.total}
            testId="preview-charges"
          />
        ) : null}
        <Stat label="Already imported" value={String(preview.skipped)} testId="preview-skipped" />
        <Stat
          label="Suspected duplicates"
          value={String(preview.suspected)}
          testId="preview-suspected"
        />
        <Stat label="Rows refused" value={String(preview.refusedCount)} testId="preview-refused" />
        {preview.openingBalance !== null ? (
          <Stat label="Opening balance" value={preview.openingBalance} />
        ) : null}
        {preview.closingBalance !== null ? (
          <Stat label="Closing balance" value={preview.closingBalance} />
        ) : null}
      </dl>
      {preview.charges.count > 0 ? (
        <p className="m-0 text-xs text-fg-muted" data-testid="preview-charges-note">
          A charge on money coming in becomes its own debit line, so credits and debits can each be
          more than your bank&apos;s totals by those charges. The money in and out nets the same.
        </p>
      ) : null}
      {preview.balanceCheck === "ok" && preview.balanceMode === "before_after" ? (
        <p className="m-0 text-sm" data-testid="preview-balance">
          The balances add up: on every line the balance before, less the debit or plus the credit,
          is the balance after, and opening plus credits less debits is the closing balance.
        </p>
      ) : preview.balanceCheck === "ok" ? (
        <p className="m-0 text-sm" data-testid="preview-balance">
          The balances add up: opening plus credits less debits is the closing balance.
        </p>
      ) : preview.balanceCheck === "failed" && preview.balanceFailedRows.length > 0 ? (
        <p className="m-0 text-sm font-medium" data-testid="preview-balance">
          The balances don&apos;t add up on {plural(preview.balanceFailedRows.length, "line")}: the
          balance before, less the debit or plus the credit, isn&apos;t the balance after (row
          {preview.balanceFailedRows.length === 1 ? "" : "s"}{" "}
          {preview.balanceFailedRows.slice(0, 12).join(", ")}
          {preview.balanceFailedRows.length > 12 ? " and more" : ""}). You can still import it.
        </p>
      ) : preview.balanceCheck === "failed" ? (
        <p className="m-0 text-sm font-medium" data-testid="preview-balance">
          The balances don&apos;t add up: opening plus credits less debits isn&apos;t the closing
          balance. Check the file covers one unbroken period. You can still import it.
        </p>
      ) : (
        <p className="m-0 text-sm text-fg-muted" data-testid="preview-balance">
          No running balance on every line, so the balances aren&apos;t checked.
        </p>
      )}
      {preview.warnings.length > 0 ? (
        <div className="flex flex-col gap-1.5" data-testid="preview-warnings">
          <p className="m-0 text-sm font-medium">
            The file&apos;s own account summary, checked against the lines read. You can still
            import it:
          </p>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm">
            {preview.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {preview.skipped > 0 ? (
        <p className="m-0 text-sm" data-testid="preview-skipped-note">
          {plural(preview.skipped, "line was", "lines were")} already imported
          {preview.skippedFirstImportedAt
            ? ` on ${formatDate(preview.skippedFirstImportedAt.slice(0, 10))}`
            : ""}
          . They are skipped.
        </p>
      ) : null}
      {preview.suspected > 0 ? (
        <p className="m-0 text-sm">
          {plural(preview.suspected, "line looks", "lines look")} like a line already imported with
          another balance or reference. They are held for you to keep or ignore, never matched
          twice.
        </p>
      ) : null}
      {preview.nonTransactionRows.length > 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          {plural(preview.nonTransactionRows.length, "row")} with no date and no amount (such as an
          opening balance or a footer) {preview.nonTransactionRows.length === 1 ? "is" : "are"} not
          a transaction: row{preview.nonTransactionRows.length === 1 ? "" : "s"}{" "}
          {preview.nonTransactionRows.slice(0, 12).join(", ")}
          {preview.nonTransactionRows.length > 12 ? " and more" : ""}.
        </p>
      ) : null}
      {preview.refused.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-sm font-medium">
            {plural(preview.refusedCount, "row")} can&apos;t be read and won&apos;t be imported:
          </p>
          <ul
            className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm"
            data-testid="preview-refused-rows"
          >
            {preview.refused.slice(0, 20).map((r) => (
              <li key={`${r.row}-${r.column ?? ""}`}>{r.message}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="min-w-0 overflow-x-auto rounded-lg border border-line bg-background">
        <table className="w-full min-w-[640px] border-collapse text-sm">
          <caption className="px-3 pt-2 text-left text-xs text-fg-muted">
            The first {preview.sample.length} lines as they will be stored
          </caption>
          <thead>
            <tr className="border-b border-line text-left text-xs text-fg-muted">
              <th className="px-3 py-2 font-medium">Row</th>
              <th className="px-3 py-2 font-medium">Value date</th>
              <th className="px-3 py-2 font-medium">Narration</th>
              <th className="px-3 py-2 text-right font-medium">Credit</th>
              <th className="px-3 py-2 text-right font-medium">Debit</th>
              <th className="px-3 py-2 text-right font-medium">Balance</th>
            </tr>
          </thead>
          <tbody>
            {preview.sample.map((line, i) => (
              <tr key={`${line.row}-${i}`} className="border-b border-line last:border-0">
                <td className="px-3 py-2 tabular-nums">{line.row}</td>
                <td className="px-3 py-2 whitespace-nowrap">{formatDate(line.valueDate)}</td>
                <td className="max-w-[280px] px-3 py-2 break-words">{line.narration}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {line.direction === "credit" ? line.amount : ""}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {line.direction === "debit" ? line.amount : ""}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{line.balance ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The top of the file with column letters, from the header row down. */
function RawPreview({ rows, headerRow }: { rows: string[][]; headerRow: number }) {
  const shown = rows.slice(Math.max(0, headerRow - 1), headerRow + 9);
  const width = Math.max(0, ...shown.map((r) => r.length));
  return (
    <div className="min-w-0 overflow-x-auto rounded-lg border border-line">
      <table className="w-full border-collapse text-xs" data-testid="statement-raw-preview">
        <caption className="px-3 pt-2 text-left text-xs text-fg-muted">
          Row {headerRow} (the column titles) and the rows below it, as in the file
        </caption>
        <thead>
          <tr className="border-b border-line text-left text-fg-muted">
            <th className="px-2 py-1.5 font-medium">Row</th>
            {Array.from({ length: width }, (_, i) => (
              <th key={i} className="px-2 py-1.5 font-medium">
                {columnLetter(i)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((row, r) => (
            <tr
              key={r}
              className={
                r === 0
                  ? "border-b border-line font-semibold"
                  : "border-b border-line last:border-0"
              }
            >
              <td className="px-2 py-1.5 text-fg-muted tabular-nums">{headerRow + r}</td>
              {Array.from({ length: width }, (_, c) => (
                <td key={c} className="max-w-[220px] truncate px-2 py-1.5" title={row[c] ?? ""}>
                  {row[c] ?? ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] items-start gap-4";

/**
 * "Import bank statement": the account and the file; the file goes straight to the private
 * bucket at the path the server gave; the server reads it back and suggests a mapping
 * ("Map the columns", with the top of the file); "Check the lines" shows what will be imported;
 * "Import" records it.
 */
export function StatementImport({
  accounts,
  canOpenMoneyIn = false,
}: {
  accounts: { id: string; label: string; status: "active" | "retired" }[];
  /** Slice 11.10: the person may open Money in, so the next step can be a button there. */
  canOpenMoneyIn?: boolean;
}) {
  const router = useRouter();
  const id = useId();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [upload, setUpload] = useState<Upload | null>(null);
  const [view, setView] = useState<StatementFileView | null>(null);
  const [draft, setDraft] = useState<Draft>(draftOf(null));
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [savedFormatId, setSavedFormatId] = useState<string>("");
  const [refreshing, startTransition] = useTransition();
  const busy =
    phase.kind === "uploading" ||
    phase.kind === "reading" ||
    phase.kind === "checking" ||
    phase.kind === "importing" ||
    refreshing;

  function reset() {
    setPhase({ kind: "idle" });
    setError(null);
    setUpload(null);
    setView(null);
    setDraft(draftOf(null));
    setTemplateId(null);
    setSavedFormatId("");
  }

  async function uploadAndRead(form: HTMLFormElement) {
    setError(null);
    const file = new FormData(form).get("statement");
    if (!(file instanceof File) || file.size === 0) {
      setError("Choose the statement file.");
      return;
    }
    const chosen = checkChosenStatement(file);
    if (!chosen.ok) {
      setError(chosen.message);
      return;
    }
    setPhase({ kind: "uploading" });
    const started = await startStatementUploadAction({
      accountId,
      fileName: file.name,
      size: file.size,
    });
    if (!started.ok) {
      setPhase({ kind: "idle" });
      setError(started.message);
      return;
    }
    const { error: uploadError } = await createBrowserSupabase()
      .storage.from(STATEMENTS_BUCKET)
      .uploadToSignedUrl(started.path, started.token, file, { contentType: started.contentType });
    if (uploadError) {
      setPhase({ kind: "idle" });
      setError("The upload didn't finish. Check your connection and try again.");
      return;
    }
    const ref: Upload = { accountId, importId: started.importId, fileExt: started.fileExt };
    setUpload(ref);
    setPhase({ kind: "reading" });
    const read = await readStatementAction(ref);
    if (!read.ok) {
      setPhase({ kind: "idle" });
      setUpload(null);
      setError(read.message);
      return;
    }
    setView(read.view);
    setDraft(draftOf(read.view.start.columnMap));
    setTemplateId(read.view.start.templateId);
    setSavedFormatId(read.view.start.savedFormatId ?? "");
    setPhase({ kind: "mapping" });
  }

  async function check() {
    if (!upload || !view) return;
    setError(null);
    const mapped = mapOf(draft, view.rows);
    if (!mapped.ok) {
      setError(mapped.message);
      return;
    }
    setPhase({ kind: "checking" });
    const result = await previewStatementAction({ ...upload, columnMap: mapped.map, templateId });
    if (!result.ok) {
      setPhase({ kind: "mapping" });
      setError(result.message);
      return;
    }
    setPhase({ kind: "confirm", preview: result.preview });
  }

  async function runImport(preview: StatementPreview) {
    if (!upload || !view) return;
    const mapped = mapOf(draft, view.rows);
    if (!mapped.ok) return;
    setError(null);
    setPhase({ kind: "importing", preview });
    const result = await importStatementAction({ ...upload, columnMap: mapped.map, templateId });
    if (!result.ok) {
      setPhase({ kind: "confirm", preview });
      setError(result.message);
      return;
    }
    setPhase({ kind: "done", imported: result.imported });
    startTransition(() => router.refresh());
  }

  const header = view ? (view.rows[draft.headerRow - 1] ?? []) : [];
  const columnOptions = Array.from(
    { length: Math.max(view?.columnCount ?? 0, header.length) },
    (_, i) => ({
      value: String(i),
      label: header[i]?.trim()
        ? `${columnLetter(i)} · ${header[i]!.trim().slice(0, 40)}`
        : columnLetter(i),
    }),
  );
  const setField = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setTemplateId(null);
    setSavedFormatId("");
    if (phase.kind === "confirm") setPhase({ kind: "mapping" });
  };

  const status =
    phase.kind === "uploading"
      ? "Uploading the statement…"
      : phase.kind === "reading"
        ? "Reading the file…"
        : phase.kind === "checking"
          ? "Checking every line…"
          : phase.kind === "importing"
            ? "Importing…"
            : null;

  if (phase.kind === "done") {
    const r = phase.imported;
    // Slice 11.10: the credits this statement left waiting in Suggested, with a button to them.
    const next = importNextStep({ suggested: r.paymentsSuggested, canOpenMoneyIn });
    return (
      <div className="flex flex-col gap-3" data-testid="statement-imported">
        <p className="m-0 text-base font-semibold">
          Imported {plural(r.inserted, "line")} from {plural(r.linesRead, "line")} read.
        </p>
        <p className="m-0 text-sm">
          {r.skipped} already imported and skipped · {r.suspected} held as suspected duplicates
          {r.balanceCheck === "failed" ? " · the balances don't add up" : ""}
        </p>
        {r.paymentsConfirmed > 0 || r.paymentsSuggested > 0 ? (
          <p className="m-0 text-sm" data-testid="payments-matched">
            {r.paymentsConfirmed > 0
              ? `${plural(r.paymentsConfirmed, "payment")} matched to ${r.paymentsConfirmed === 1 ? "its invoice" : "their invoices"} exactly. `
              : ""}
            {r.paymentsSuggested > 0
              ? `${plural(r.paymentsSuggested, "credit")} waiting in Suggested. `
              : ""}
            <Link
              href="/app/collections"
              className="font-semibold text-signal underline-offset-2 hover:underline"
            >
              See money in
            </Link>
          </p>
        ) : null}
        {next ? (
          <div className="flex flex-col gap-2" data-testid="statement-next">
            <p className="m-0 text-sm">{next.text}</p>
            <Button asChild className="h-11 w-fit rounded-lg px-5">
              <Link href={next.href!} data-testid="review-suggested">
                {next.label}
              </Link>
            </Button>
          </div>
        ) : null}
        {r.payoutsMatched > 0 ? (
          <p className="m-0 text-sm" data-testid="payouts-matched">
            {plural(r.payoutsMatched, "salary debit")} matched to{" "}
            {r.payoutsMatched === 1 ? "its" : "their"} payroll bank{" "}
            {r.payoutsMatched === 1 ? "file" : "files"}.{" "}
            <Link
              href="/app/collections/money-out"
              className="font-semibold text-signal underline-offset-2 hover:underline"
            >
              See money out
            </Link>
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href={`/app/collections/statements?import=${r.importId}`}
            className="text-sm font-semibold text-signal underline-offset-2 hover:underline"
          >
            See the lines
          </Link>
          <Button type="button" variant="outline" className="h-11 rounded-lg px-5" onClick={reset}>
            Import another statement
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-5" data-testid="statement-import">
      {phase.kind === "idle" || phase.kind === "uploading" || phase.kind === "reading" ? (
        <form
          noValidate
          aria-label="Import bank statement"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void uploadAndRead(event.currentTarget);
          }}
        >
          <div className={GRID}>
            <SelectField
              label="Account"
              name="accountId"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              options={accounts.map((a) => ({
                value: a.id,
                label: a.status === "retired" ? `${a.label} (replaced)` : a.label,
              }))}
              disabled={busy}
            />
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={`${id}-file`} className="text-[13px] font-medium">
                Statement file
              </label>
              <input
                id={`${id}-file`}
                type="file"
                name="statement"
                accept={STATEMENT_ACCEPT}
                aria-describedby={`${id}-file-note`}
                disabled={busy}
                className="block w-full min-w-0 rounded-lg border border-line bg-background p-2 text-sm file:mr-3 file:h-9 file:rounded-lg file:border file:border-line file:bg-surface file:px-3 file:text-sm file:font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
              />
              <p id={`${id}-file-note`} className="m-0 text-xs text-fg-muted">
                {STATEMENT_TYPE_HINT} Export it from your bank&apos;s internet banking.
              </p>
            </div>
          </div>
          {error ? <FormAlert message={error} /> : null}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={busy} className="h-11 rounded-lg px-5 text-sm">
              Upload and read
            </Button>
            <p role="status" className="m-0 text-sm text-fg-muted">
              {status}
            </p>
          </div>
        </form>
      ) : view ? (
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h3 className="m-0 text-base font-semibold">Map the columns</h3>
            <p className="m-0 text-sm text-fg-muted">
              {view.start.savedFormatId
                ? "This file fits the format saved for this account. Check it, then check the lines."
                : view.start.templateId && view.suggestion.templateId === view.start.templateId
                  ? `We recognised this file as a ${view.suggestion.label} export and mapped its columns. Check them, then check the lines.`
                  : view.start.columnMap
                    ? "We guessed each column from its title. Check them, then check the lines. The mapping is saved for this account."
                    : "Say which column holds each value. The mapping is saved for this account."}
            </p>
          </div>
          {view.savedFormats.length > 0 ? (
            <SelectField
              label="Saved format"
              value={savedFormatId}
              placeholder="Map by hand"
              options={view.savedFormats.map((f) => ({
                value: f.id,
                label: `${f.name} (${formatDate(f.createdAt.slice(0, 10))})${f.fits ? "" : ": titles don't match this file"}`,
              }))}
              onChange={(e) => {
                const chosen = view.savedFormats.find((f) => f.id === e.target.value);
                setSavedFormatId(e.target.value);
                if (chosen) {
                  setDraft(draftOf(chosen.columnMap));
                  setTemplateId(chosen.templateId);
                }
                if (phase.kind === "confirm") setPhase({ kind: "mapping" });
              }}
              disabled={busy}
            />
          ) : null}
          <div className={GRID}>
            <Field
              label="Row with the column titles"
              type="number"
              min={1}
              max={Math.max(1, view.rows.length)}
              value={draft.headerRow}
              onChange={(e) => {
                const n = Math.trunc(Number(e.target.value));
                if (Number.isFinite(n) && n >= 1 && n <= Math.max(1, view.rows.length)) {
                  setField("headerRow", n);
                }
              }}
              disabled={busy}
            />
            <SelectField
              label="Value date"
              value={draft.dateColumn}
              placeholder="Choose a column"
              options={columnOptions}
              onChange={(e) => setField("dateColumn", e.target.value)}
              disabled={busy}
            />
            <SelectField
              label="Dates like 03/10/2026 are"
              value={draft.dateOrder}
              options={[
                { value: "dmy", label: "Day first (3 Oct 2026)" },
                { value: "mdy", label: "Month first (10 Mar 2026)" },
              ]}
              onChange={(e) => setField("dateOrder", e.target.value as "dmy" | "mdy")}
              disabled={busy}
            />
            <SelectField
              label="Narration"
              value={draft.narrationColumn}
              placeholder="Choose a column"
              options={columnOptions}
              onChange={(e) => setField("narrationColumn", e.target.value)}
              disabled={busy}
            />
            <SelectField
              label="Money is in"
              value={draft.mode}
              options={[
                { value: "split", label: "A credit and a debit column" },
                { value: "signed", label: "One amount with a sign" },
                { value: "drcr", label: "One amount and a DR/CR column" },
              ]}
              onChange={(e) => setField("mode", e.target.value as AmountMode)}
              disabled={busy}
            />
            {draft.mode === "split" ? (
              <>
                <SelectField
                  label="Credit (money in)"
                  value={draft.creditColumn}
                  placeholder="Choose a column"
                  options={columnOptions}
                  onChange={(e) => setField("creditColumn", e.target.value)}
                  disabled={busy}
                />
                <SelectField
                  label="Debit (money out)"
                  value={draft.debitColumn}
                  placeholder="Choose a column"
                  options={columnOptions}
                  onChange={(e) => setField("debitColumn", e.target.value)}
                  disabled={busy}
                />
              </>
            ) : (
              <SelectField
                label="Amount"
                value={draft.amountColumn}
                placeholder="Choose a column"
                options={columnOptions}
                onChange={(e) => setField("amountColumn", e.target.value)}
                disabled={busy}
              />
            )}
            {draft.mode === "signed" ? (
              <SelectField
                label="Credits (money in) are"
                value={draft.creditSign}
                options={[
                  { value: "positive", label: "Positive, debits negative" },
                  { value: "negative", label: "Negative, debits positive" },
                ]}
                onChange={(e) => setField("creditSign", e.target.value as "positive" | "negative")}
                disabled={busy}
              />
            ) : null}
            {draft.mode === "drcr" ? (
              <SelectField
                label="DR/CR"
                value={draft.drcrColumn}
                placeholder="Choose a column"
                options={columnOptions}
                onChange={(e) => setField("drcrColumn", e.target.value)}
                disabled={busy}
              />
            ) : null}
            <SelectField
              label="Balance (optional)"
              value={draft.balanceColumn}
              placeholder="None"
              options={columnOptions}
              onChange={(e) => setField("balanceColumn", e.target.value)}
              disabled={busy}
            />
            {draft.balanceColumn !== "" ? (
              <SelectField
                label="Balance before (optional)"
                hint="When each row shows its balance before and after, each row is checked on its own."
                value={draft.balanceBeforeColumn}
                placeholder="None"
                options={columnOptions}
                onChange={(e) => setField("balanceBeforeColumn", e.target.value)}
                disabled={busy}
              />
            ) : null}
            <SelectField
              label="Bank reference (optional)"
              value={draft.referenceColumn}
              placeholder="None"
              options={columnOptions}
              onChange={(e) => setField("referenceColumn", e.target.value)}
              disabled={busy}
            />
          </div>
          <RawPreview rows={view.rows} headerRow={draft.headerRow} />
          {phase.kind === "confirm" || phase.kind === "importing" ? (
            <PreviewCard preview={phase.preview} />
          ) : null}
          {(phase.kind === "confirm" || phase.kind === "importing") &&
          phase.preview.alreadyImportedAt ? (
            <FormAlert
              message={`This file was already imported on ${formatDate(phase.preview.alreadyImportedAt.slice(0, 10))}. Nothing will be added.`}
            />
          ) : null}
          {error ? <FormAlert message={error} /> : null}
          <div className="flex flex-wrap items-center gap-3">
            {phase.kind === "confirm" || phase.kind === "importing" ? (
              <Button
                type="button"
                disabled={busy || phase.preview.alreadyImportedAt !== null}
                className="h-11 rounded-lg px-5 text-sm"
                onClick={() => void runImport(phase.preview)}
              >
                {phase.preview.toAdd > 0
                  ? `Import ${plural(phase.preview.toAdd, "line")}`
                  : "Record the import (nothing new)"}
              </Button>
            ) : (
              <Button
                type="button"
                disabled={busy}
                className="h-11 rounded-lg px-5 text-sm"
                onClick={() => void check()}
              >
                Check the lines
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              className="h-11 rounded-lg px-5 text-sm"
              onClick={reset}
            >
              Start again
            </Button>
            <p role="status" className="m-0 text-sm text-fg-muted">
              {status}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
