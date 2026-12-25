import type { ReactNode } from "react";

import { formatShortDay } from "@/lib/roster";

/** Slice 3.5: the warnings list on the rota and Timesheets. It warns; it never blocks. */

export interface WarningRow {
  key: string;
  name: string;
  date: string;
  text: string;
  /** A form to record what happened, where one applies. */
  action?: ReactNode;
}

const SHOWN = 50;

export function WorkWarnings({ rows, note }: { rows: readonly WarningRow[]; note?: string }) {
  if (rows.length === 0 && !note) return null;
  return (
    <section
      aria-label="Working time checks"
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-line p-3"
      data-testid="work-warnings"
    >
      <h2 className="m-0 font-display text-base font-bold">
        {rows.length === 0
          ? "Working time checks"
          : `${rows.length} working time ${rows.length === 1 ? "check" : "checks"}`}
      </h2>
      {note ? <p className="m-0 text-sm text-fg-muted">{note}</p> : null}
      {rows.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {rows.slice(0, SHOWN).map((row) => (
            <li key={row.key} className="flex min-w-0 flex-col gap-1 text-sm">
              <span className="break-words">
                <span className="font-semibold">{row.name}</span> · {formatShortDay(row.date)} ·{" "}
                {row.text}
              </span>
              {row.action}
            </li>
          ))}
        </ul>
      ) : null}
      {rows.length > SHOWN ? (
        <p className="m-0 text-sm text-fg-muted">{rows.length - SHOWN} more not shown.</p>
      ) : null}
    </section>
  );
}
