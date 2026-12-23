"use client";

import { useId } from "react";

import type { LiraPick } from "@/lib/lira";

/**
 * The rows of a Lira pick card (decision 28, "Fill tomorrow's gaps"; reusable by later cards):
 * every row starts ticked, and the person unticks any they don't want before Confirm. Only the
 * keys still ticked go back to the server, which changes those rows only and checks each again.
 * Values are plain text. Each row is a 44 px tap target, so it works at 390 px. Ids are unique
 * per card (`useId`), so two pick cards open in the panel never toggle each other's rows.
 */
export function LiraCardPick({
  pick,
  ticked,
  onToggle,
  disabled,
}: {
  pick: LiraPick;
  ticked: ReadonlySet<string>;
  onToggle: (key: string) => void;
  disabled: boolean;
}) {
  const base = useId();
  const count = pick.rows.filter((r) => ticked.has(r.key)).length;
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0" data-testid="lira-card-pick">
      <legend className="mb-1 flex w-full flex-wrap justify-between gap-x-2 p-0 text-sm">
        <span className="font-semibold">{pick.label}</span>
        <span className="text-fg-muted" data-testid="lira-card-pick-count">
          {count} of {pick.rows.length} ticked
        </span>
      </legend>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {pick.rows.map((row) => {
          const id = `${base}-pick-${row.key}`;
          return (
            <li key={row.key}>
              <label
                htmlFor={id}
                className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-line px-3 py-2 text-sm has-[:disabled]:cursor-default"
              >
                <input
                  data-kept
                  id={id}
                  type="checkbox"
                  className="mt-0.5 size-4 shrink-0"
                  checked={ticked.has(row.key)}
                  onChange={() => onToggle(row.key)}
                  disabled={disabled}
                  data-key={row.key}
                />
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium break-words">{row.after}</span>
                  <span className="break-words">{row.label}</span>
                  {row.note ? <span className="break-words text-fg-muted">{row.note}</span> : null}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
