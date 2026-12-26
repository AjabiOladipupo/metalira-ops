"use client";

import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { NIGERIAN_STATES } from "@/lib/company";
import { formatDate } from "@/lib/dates";
import { formatNaira, toKobo } from "@/lib/money";
import { BILL_CATEGORIES, BILL_CATEGORY_LABELS } from "@/lib/suppliers/bills";
import {
  REQUIRED_FIELDS,
  UPLOAD_FIELDS,
  UPLOAD_FIELD_LABELS,
  UPLOAD_MAX_BYTES,
  UPLOAD_MAX_ROWS,
  type ColumnChoice,
  type PreviewRow,
  type RowChoice,
  type UploadDates,
} from "@/lib/suppliers/upload";
import {
  confirmSupplierFileAction,
  previewSupplierFileAction,
  readSupplierFileAction,
} from "@/server/revenue/bill-actions";
import type { ReadSupplierFile } from "@/server/revenue/bill-upload";

const INPUT = "h-11 w-full rounded-lg border border-line bg-background px-3 text-base";
const LABEL = "flex flex-col gap-1 text-sm font-medium";
const GRID = "grid gap-3 sm:grid-cols-2 lg:grid-cols-3";

const STATUS: Record<PreviewRow["status"], string> = {
  ready: "Ready",
  fix: "Needs fixing",
  repeat: "Possible repeat",
};

const naira = (kobo: string) => (kobo ? formatNaira(toKobo(BigInt(kobo))) : "not read");
const countOf = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

interface Props {
  requests: { id: string; label: string }[];
  requestRequired: boolean;
}

/** The choices a new supplier, or every row, needs. Also used to set them for all rows. */
function ChoiceFields({
  choice,
  onChange,
  work,
  supplier,
  requests,
  tax,
}: {
  choice: RowChoice;
  onChange: (patch: RowChoice) => void;
  work: boolean;
  supplier: boolean;
  requests: Props["requests"];
  tax?: boolean;
}) {
  const select = (
    label: string,
    value: string,
    key: keyof RowChoice,
    options: [string, string][],
  ) => (
    <label className={LABEL}>
      {label}
      <select
        data-kept
        value={value}
        onChange={(e) => onChange({ [key]: e.target.value })}
        className={INPUT}
      >
        <option value="">Choose</option>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className={GRID}>
      {work
        ? select(
            "What the bill is for",
            choice.billFor ?? "",
            "billFor",
            BILL_CATEGORIES.map((c) => [c, BILL_CATEGORY_LABELS[c]]),
          )
        : null}
      {supplier ? (
        <>
          {select("New suppliers are", choice.kind ?? "", "kind", [
            ["company", "Limited companies"],
            ["individual", "Individuals or business names"],
          ])}
          {select("Resident in Nigeria?", choice.resident ?? "", "resident", [
            ["yes", "Yes"],
            ["no", "No"],
          ])}
          {select(
            "State (not needed for companies)",
            choice.state ?? "",
            "state",
            NIGERIAN_STATES.map((s) => [s, s]),
          )}
        </>
      ) : null}
      {requests.length > 0
        ? select(
            "Purchase request",
            choice.requestId ?? "",
            "requestId",
            requests.map((r) => [r.id, r.label]),
          )
        : null}
      {tax ? (
        <>
          <label className={LABEL}>
            Tax to take (naira)
            <input
              inputMode="decimal"
              data-kept
              value={choice.tax ?? ""}
              onChange={(e) => onChange({ tax: e.target.value })}
              className={INPUT}
            />
          </label>
          <label className={LABEL}>
            Or why there is none
            <input
              maxLength={500}
              data-kept
              value={choice.taxReason ?? ""}
              onChange={(e) => onChange({ taxReason: e.target.value })}
              className={INPUT}
            />
          </label>
        </>
      ) : null}
    </div>
  );
}

export function SupplierUpload({ requests, requestRequired }: Props) {
  const [file, setFile] = useState<ReadSupplierFile | null>(null);
  const [columns, setColumns] = useState<ColumnChoice>({});
  const [dates, setDates] = useState<UploadDates>({ invoiceDate: "", dueDate: "" });
  const [choices, setChoices] = useState<Record<string, RowChoice>>({});
  const [all, setAll] = useState<RowChoice>({});
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [stale, setStale] = useState(false);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [busy, startTransition] = useTransition();

  /** A request that never gets an answer (network, size, a new release) says so. */
  const start = (work: () => Promise<void>) =>
    startTransition(async () => {
      try {
        await work();
      } catch (cause) {
        unstable_rethrow(cause);
        setError("That didn't go through. Reload the page and try again, or upload fewer rows.");
      }
    });

  const input = () => ({
    headers: file!.headers,
    rows: file!.rows,
    columns,
    dates,
    choices,
  });

  const changed = () => {
    setStale(true);
    setError(undefined);
  };

  const read = (chosen: File | undefined) => {
    if (!chosen) return;
    setError(undefined);
    setSaved(undefined);
    setFile(null);
    setPreview(null);
    if (chosen.size > UPLOAD_MAX_BYTES) {
      setError("The file is larger than 1.5 MB.");
      return;
    }
    start(async () => {
      const form = new FormData();
      form.set("file", chosen);
      const result = await readSupplierFileAction(form);
      if (!result.ok) return setError(result.message);
      setFile(result);
      setColumns(result.columns);
      setChoices({});
      setAll({});
    });
  };

  const check = () =>
    start(async () => {
      setError(undefined);
      const result = await previewSupplierFileAction(input());
      if (!result.ok) return setError(result.message);
      // Keep what the person had ticked; a row that has just become ready starts ticked.
      const before = new Map(preview?.map((r) => [r.line, r.status]));
      setTicked(
        new Set(
          result.rows
            .filter((r) =>
              before.get(r.line) === r.status ? ticked.has(r.line) : r.status === "ready",
            )
            .map((r) => r.line),
        ),
      );
      setPreview(result.rows);
      setStale(false);
    });

  const save = () =>
    start(async () => {
      setError(undefined);
      const result = await confirmSupplierFileAction({
        ...input(),
        uploadId: file!.uploadId,
        include: [...ticked],
        repeats: (preview ?? [])
          .filter((r) => r.status === "repeat" && ticked.has(r.line))
          .map((r) => r.line),
      });
      if (!result.ok) return setError(result.message);
      setSaved(
        `${countOf(result.bills, "bill")} saved, ${countOf(result.suppliers, "new supplier")}, ${countOf(
          result.accounts,
          "account",
        )} waiting for a second person.`,
      );
      setFile(null);
      setPreview(null);
    });

  const setRow = (line: number, patch: RowChoice) => {
    setChoices((c) => ({ ...c, [line]: { ...c[line], ...patch } }));
    changed();
  };

  /** Sets one choice on every row. A row the file already answers keeps the file's kind of work. */
  const setEvery = (patch: RowChoice) => {
    setAll((a) => ({ ...a, ...patch }));
    setChoices((c) => {
      const next = { ...c };
      for (const row of file!.rows) {
        const read = preview?.find((r) => r.line === row.line);
        if (patch.billFor !== undefined && read?.billFor && !c[row.line]?.billFor) continue;
        next[row.line] = { ...next[row.line], ...patch };
      }
      return next;
    });
    changed();
  };

  const matched = REQUIRED_FIELDS.every((f) => columns[f] !== undefined);
  const count = (status: PreviewRow["status"]) =>
    preview?.filter((r) => r.status === status).length ?? 0;

  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-sm">
        An Excel (.xlsx) or CSV file of bills still to be paid, up to {UPLOAD_MAX_ROWS} rows, with
        column titles. The file is read and not kept. Nothing is saved until you confirm.
      </p>
      {saved ? (
        <p role="status" className="m-0 text-base font-semibold">
          {saved}{" "}
          <Link href="/app/costs/bills" className="underline">
            See the bills
          </Link>
        </p>
      ) : null}
      <label className={LABEL}>
        File
        <input
          type="file"
          accept=".csv,.xlsx"
          disabled={busy}
          onChange={(e) => {
            read(e.target.files?.[0]);
            e.target.value = "";
          }}
          className="min-h-11 text-sm"
        />
      </label>
      <FormAlert message={error} />

      {file ? (
        <>
          <section className="flex flex-col gap-2">
            <h2 className="m-0 text-base font-semibold">Match your columns</h2>
            <p className="m-0 text-sm">
              Supplier, amount before VAT and invoice number are needed. Your choice is remembered.
            </p>
            <div className={GRID}>
              {UPLOAD_FIELDS.map((field) => (
                <label key={field} className={LABEL}>
                  {UPLOAD_FIELD_LABELS[field]}
                  <select
                    data-kept
                    value={columns[field] ?? ""}
                    onChange={(e) => {
                      const next = { ...columns };
                      if (e.target.value === "") delete next[field];
                      else next[field] = Number(e.target.value);
                      setColumns(next);
                      changed();
                    }}
                    className={INPUT}
                  >
                    <option value="">Not in the file</option>
                    {file.headers.map((title, i) => (
                      <option key={i} value={i}>
                        {title || `Column ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              {(["invoiceDate", "dueDate"] as const).map((key) => (
                <label key={key} className={LABEL}>
                  {key === "invoiceDate" ? "Invoice date" : "Due date"} for rows without one
                  <input
                    type="date"
                    data-kept
                    value={dates[key]}
                    onChange={(e) => {
                      setDates({ ...dates, [key]: e.target.value });
                      changed();
                    }}
                    className={INPUT}
                  />
                </label>
              ))}
            </div>
          </section>
          {preview ? (
            <details>
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
                Set the same answer on every row
              </summary>
              <ChoiceFields choice={all} onChange={setEvery} work supplier requests={requests} />
            </details>
          ) : null}
          <Button
            type="button"
            variant={preview && !stale ? "outline" : "default"}
            disabled={busy || !matched}
            onClick={check}
            className="h-11 w-fit"
          >
            {preview ? "Check again" : "Check the rows"}
          </Button>
        </>
      ) : null}

      {file && preview ? (
        <>
          <p role="status" className="m-0 text-base font-semibold">
            {count("ready")} ready, {count("fix")} need fixing, {count("repeat")} possible repeats.
          </p>
          <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {preview.map((row) => {
              const choice = choices[row.line] ?? {};
              return (
                <li key={row.line} className="flex flex-col gap-2 py-3">
                  <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
                    <input
                      type="checkbox"
                      className="size-5"
                      disabled={row.status === "fix"}
                      data-kept
                      checked={row.status !== "fix" && ticked.has(row.line)}
                      onChange={(e) => {
                        const next = new Set(ticked);
                        if (e.target.checked) next.add(row.line);
                        else next.delete(row.line);
                        setTicked(next);
                      }}
                    />
                    <span>
                      Row {row.line}, {STATUS[row.status].toLowerCase()}:{" "}
                      {row.supplierName || "no supplier"}
                      {row.isNewSupplier ? " (new supplier)" : ""}
                    </span>
                  </label>
                  <p className="m-0 text-sm">
                    Invoice {row.invoiceNumber || "not read"}
                    {row.invoiceDate ? `, dated ${formatDate(row.invoiceDate)}` : ""}
                    {row.dueDate ? `, due ${formatDate(row.dueDate)}` : ""}. Before VAT{" "}
                    {naira(row.amountKobo)}, VAT {naira(row.vatKobo)}
                    {row.taxKobo ? `, tax to take ${naira(row.taxKobo)}` : ""}.
                    {row.fileWork ? ` The file says "${row.fileWork}".` : ""}
                  </p>
                  {row.problems.map((p) => (
                    <p key={p} className="m-0 text-sm font-medium">
                      {p}
                    </p>
                  ))}
                  {row.notes.map((n) => (
                    <p key={n} className="m-0 text-sm">
                      {n}
                    </p>
                  ))}
                  {row.supplierOptions.length > 0 ? (
                    <label className={LABEL}>
                      Which supplier
                      <select
                        data-kept
                        value={choice.supplier ?? ""}
                        onChange={(e) => setRow(row.line, { supplier: e.target.value })}
                        className={INPUT}
                      >
                        <option value="">Choose</option>
                        {row.supplierOptions.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                        <option value="new">A new supplier</option>
                      </select>
                    </label>
                  ) : null}
                  <details open={row.status === "fix"}>
                    <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
                      Answers for row {row.line}
                    </summary>
                    <ChoiceFields
                      choice={{ ...choice, billFor: choice.billFor || row.billFor }}
                      onChange={(patch) => setRow(row.line, patch)}
                      work
                      supplier={row.isNewSupplier}
                      requests={requests}
                      tax={(choice.billFor || row.billFor) === "not_listed"}
                    />
                  </details>
                </li>
              );
            })}
          </ul>
          <p className="m-0 text-sm">
            VAT from a list is not marked as claimable, because no invoice is attached. Mark it on
            each bill.{requestRequired ? " Every bill needs an approved purchase request." : ""}
          </p>
          <Button
            type="button"
            disabled={busy || stale || !matched || ticked.size === 0}
            onClick={save}
            className="h-11 w-fit"
          >
            Save {countOf(ticked.size, "bill")}
          </Button>
          {stale ? <p className="m-0 text-sm">Check again before saving.</p> : null}
        </>
      ) : null}
    </div>
  );
}
