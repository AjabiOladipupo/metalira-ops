import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { Button } from "@/components/ui/button";
import { PublishToday } from "@/components/shell/today-bell";
import { ALL_CLEAR, couldntCheck, isAllClear, type TodayList } from "@/lib/home/today";

/**
 * Home's "Needs you today" (slice 11.1): one row for each thing waiting on this person, a number,
 * a plain sentence and one button to the right screen. Rows at zero don't show; with nothing
 * waiting the list is one calm sentence. `id="today"` is where the bell in the top bar lands.
 * Counts only, so nothing here names a person, an amount of pay or a personal number; the inbox
 * (slice 4.1b) lists the items.
 */
export function NeedsYouToday({
  list,
  organisationId,
}: {
  list: TodayList;
  /** The company the list is about, so the bell never shows it under another's name. */
  organisationId: string;
}) {
  const problem = couldntCheck(list);
  return (
    <section
      id="today"
      aria-labelledby="needs-you-today"
      data-testid="needs-you-today"
      className="flex scroll-mt-24 flex-col gap-3"
    >
      {/* The top bar's bell takes its number and its panel from this list: one read, so they
          never disagree. */}
      <PublishToday list={list} organisationId={organisationId} />
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 id="needs-you-today" className="m-0 type-h3">
          Needs you today
        </h2>
        {list.rows.length > 0 ? (
          <Link href="/app/inbox" className="min-h-11 py-2.5 text-sm font-medium underline">
            See each one in your inbox
          </Link>
        ) : null}
      </div>

      {isAllClear(list) ? (
        <div data-testid="today-clear">
          <EmptyState
            illustration={<Illustration name="all-covered" decorative />}
            message={ALL_CLEAR}
            noAction="Nothing is waiting, so there is nothing to do here until a row appears."
          />
        </div>
      ) : list.rows.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {list.rows.map((row) => (
            <li
              key={row.key}
              data-testid={`today-${row.key}`}
              className="flex flex-col gap-3 rounded-xl border border-line px-4 py-3 sm:flex-row sm:items-center sm:gap-4"
            >
              <div className="flex min-w-0 flex-1 items-center gap-4">
                <span className="min-w-12 shrink-0 text-center font-display text-2xl leading-none font-semibold tabular-nums">
                  {row.figure}
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-semibold">{row.title}</span>
                  <span className="text-sm text-fg-muted tabular-nums">{row.sentence}</span>
                </span>
              </div>
              <Button asChild variant="outline" className="h-11 w-full sm:w-auto">
                <Link href={row.action.href}>{row.action.label}</Link>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      {problem ? (
        <p data-testid="today-unavailable" className="m-0 text-sm text-fg-muted">
          {problem} Reload the page to try again.
        </p>
      ) : null}
    </section>
  );
}
