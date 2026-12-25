"use client";

import { useActionState, useState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { keepForm } from "@/lib/keep-form";
import {
  PENSION_COLUMN_HEADINGS,
  PENSION_COLUMNS,
  type PensionColumn,
} from "@/lib/payroll/pension-layout";
import { savePensionLayoutAction } from "@/server/payroll/pension-layout-actions";

export function PensionLayoutForm({
  pfaName,
  columns: saved,
  totalsRow,
  custom,
}: {
  pfaName: string;
  columns: readonly PensionColumn[];
  totalsRow: boolean;
  /** A layout is saved for this administrator. */
  custom: boolean;
}) {
  const [state, action] = useActionState(savePensionLayoutAction, null);
  const [columns, setColumns] = useState<readonly PensionColumn[]>(saved);
  const [totals, setTotals] = useState(totalsRow);
  const unused = PENSION_COLUMNS.filter((c) => !columns.includes(c));

  function move(index: number, by: -1 | 1) {
    const next = [...columns];
    const [item] = next.splice(index, 1);
    if (item) next.splice(index + by, 0, item);
    setColumns(next);
  }

  return (
    // The list is this component's state, so React's reset of the form after a save leaves it.
    <form action={action} onReset={keepForm(state)} className="flex max-w-xl flex-col gap-4">
      <input type="hidden" name="pfaName" value={pfaName} />
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {columns.map((c, i) => (
          <li
            key={c}
            className="flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2"
          >
            <input type="hidden" name="column" value={c} />
            <span className="min-w-0 flex-1 text-sm font-medium">
              {i + 1}. {PENSION_COLUMN_HEADINGS[c]}
            </span>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={i === 0}
              aria-label={`Move ${PENSION_COLUMN_HEADINGS[c]} up`}
              onClick={() => move(i, -1)}
            >
              Up
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={i === columns.length - 1}
              aria-label={`Move ${PENSION_COLUMN_HEADINGS[c]} down`}
              onClick={() => move(i, 1)}
            >
              Down
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              aria-label={`Remove ${PENSION_COLUMN_HEADINGS[c]}`}
              onClick={() => setColumns(columns.filter((x) => x !== c))}
            >
              Remove
            </Button>
          </li>
        ))}
      </ol>
      {unused.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-fg-muted">Add a column:</span>
          {unused.map((c) => (
            <Button
              key={c}
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => setColumns([...columns, c])}
            >
              {PENSION_COLUMN_HEADINGS[c]}
            </Button>
          ))}
        </div>
      ) : null}
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium">
        <input
          type="checkbox"
          name="totalsRow"
          data-kept
          checked={totals}
          onChange={(e) => setTotals(e.target.checked)}
          className="size-[18px] accent-foreground"
        />
        End the file with a totals row
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…">Save columns</SubmitButton>
        {custom ? (
          <Button
            type="submit"
            name="intent"
            value="standard"
            variant="outline"
            className="min-h-11"
          >
            Use the standard file
          </Button>
        ) : null}
      </div>
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : (
        <FormAlert message={state?.message} />
      )}
    </form>
  );
}
