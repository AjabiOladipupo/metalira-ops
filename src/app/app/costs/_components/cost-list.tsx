import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import { formatNaira, type Kobo } from "@/lib/money";
import {
  COST_SCHEDULE_LABELS,
  monthLabel,
  type CostTagKind,
  type Month,
} from "@/lib/revenue/costs";
import type { CostEntryView } from "@/server/revenue/costs";

import { CostEvidenceButton, ReverseCostForm } from "./cost-forms";

const money = formatNaira;

function scheduleLine(entry: CostEntryView): string {
  switch (entry.schedule) {
    case "one_off":
      return `${COST_SCHEDULE_LABELS.one_off}, ${formatDate(entry.entryDate)}`;
    case "recurring_monthly":
      return `${money(entry.amountKobo < 0n ? -entry.amountKobo : entry.amountKobo)} a month from ${monthLabel(entry.startMonth)}${entry.endMonth ? ` to ${monthLabel(entry.endMonth)}` : ""}`;
    case "spread":
      return `${money(entry.amountKobo < 0n ? -entry.amountKobo : entry.amountKobo)} over ${entry.spreadMonths} months from ${monthLabel(entry.startMonth)}`;
  }
}

/** One line on a desktop, stacked on a phone: the same row, so its forms are there once. */
const ROW =
  "flex flex-col gap-x-4 gap-y-1 lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,1.6fr)_minmax(0,1.6fr)_9rem] lg:items-start";

/** Every cost that counts in the month, newest first, with its receipt and Reverse. */
export function CostList({
  month,
  entries,
  all,
  amountOf,
  total,
  categoryName,
  tagLabel,
  projectName,
  billing,
  canWrite,
  clearHref,
  logHref,
}: {
  month: Month;
  entries: readonly CostEntryView[];
  /** Every cost read, filtered or not: which ones are reversed. */
  all: readonly CostEntryView[];
  /** What each entry costs this month. */
  amountOf: ReadonlyMap<string, Kobo>;
  total: Kobo;
  categoryName: (id: string) => string;
  tagLabel: (kind: CostTagKind, id: string | null) => string;
  projectName: ReadonlyMap<string, string>;
  billing: boolean;
  canWrite: boolean;
  /** Null when no filter is on. */
  clearHref: string | null;
  logHref: string;
}) {
  const reversed = new Set(all.flatMap((e) => (e.reversesId ? [e.reversesId] : [])));
  return (
    <section aria-labelledby="cost-list" className="flex min-w-0 flex-col gap-3">
      <h2 id="cost-list" className="m-0 type-h3">
        Every cost
      </h2>
      {entries.length === 0 ? (
        <EmptyState
          message={
            clearHref
              ? "No costs match these filters this month."
              : `No costs count in ${monthLabel(month)}.`
          }
          action={
            clearHref ? (
              <Button asChild variant="outline" className="h-11 rounded-lg px-5">
                <Link href={clearHref}>Show every cost this month</Link>
              </Button>
            ) : canWrite ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href={logHref}>Log a cost</Link>
              </Button>
            ) : undefined
          }
          noAction="Roles that may not log costs see the sentence only."
        />
      ) : (
        <div className="min-w-0 rounded-lg border border-line">
          <div
            aria-hidden
            className={`${ROW} border-b border-line px-4 py-3 text-sm font-semibold max-lg:hidden`}
          >
            <span>What it was</span>
            <span>Category and what it is for</span>
            <span>When</span>
            <span className="text-right">This month</span>
          </div>
          <ul className="m-0 flex list-none flex-col p-0" data-testid="cost-entries">
            {entries.map((e) => (
              <li
                key={e.id}
                className="flex flex-col gap-2 border-b border-line px-4 py-3"
                data-testid="cost-entry"
              >
                <div className={ROW}>
                  <span className="flex min-w-0 items-start justify-between gap-3">
                    <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                      {e.description}
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums lg:hidden" aria-hidden>
                      {money(amountOf.get(e.id) ?? 0n)}
                    </span>
                  </span>
                  <span className="flex min-w-0 flex-col text-sm [overflow-wrap:anywhere] text-fg-muted">
                    <span>
                      {categoryName(e.categoryId)} · {tagLabel(e.tagKind, e.tagId)}
                      {billing && e.rebillable ? " · Rebillable" : ""}
                    </span>
                    {e.projectId && projectName.has(e.projectId) ? (
                      <span>
                        Project:{" "}
                        <Link href={`/app/projects/${e.projectId}`}>
                          {projectName.get(e.projectId)}
                        </Link>
                      </span>
                    ) : null}
                  </span>
                  <span className="flex min-w-0 flex-col items-start gap-1 text-sm text-fg-muted">
                    {scheduleLine(e)}
                    {e.reversesId ? (
                      <Status tone="partial">Reversal: {e.reason}</Status>
                    ) : reversed.has(e.id) ? (
                      <Status tone="pending">Reversed</Status>
                    ) : null}
                  </span>
                  <span
                    className="font-semibold tabular-nums max-lg:sr-only lg:text-right"
                    data-testid="cost-month-amount"
                  >
                    {money(amountOf.get(e.id) ?? 0n)}
                  </span>
                </div>
                {e.hasEvidence || (canWrite && !e.reversesId && !reversed.has(e.id)) ? (
                  <div className="flex flex-wrap items-start gap-4">
                    {e.hasEvidence ? <CostEvidenceButton entryId={e.id} /> : null}
                    {canWrite && !e.reversesId && !reversed.has(e.id) ? (
                      <details className="w-full max-w-md">
                        <summary className="w-fit cursor-pointer text-sm font-semibold">
                          Reverse
                        </summary>
                        <div className="pt-2">
                          <ReverseCostForm entryId={e.id} />
                        </div>
                      </details>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
          <p className="m-0 flex justify-between gap-3 px-4 py-3 font-semibold">
            <span>Total</span>
            <span className="tabular-nums" data-testid="cost-list-total">
              {money(total)}
            </span>
          </p>
        </div>
      )}
    </section>
  );
}
