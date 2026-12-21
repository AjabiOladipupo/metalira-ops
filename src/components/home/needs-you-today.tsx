import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { Button } from "@/components/ui/button";
import { ALL_CLEAR, type TodayList } from "@/lib/home/today";

/**
 * Home's "Needs you today" (slice 11.1): one row for each thing waiting on this person, a number,
 * a plain sentence and one button to the right screen. Rows at zero don't show; with nothing
 * waiting the list is one calm sentence. `id="today"` is where the bell in the top bar lands.
 * Counts only, so nothing here names a person, an amount of pay or a personal number.
 */
export function NeedsYouToday({ list }: { list: TodayList }) {
  return (
    <section
      id="today"
      aria-labelledby="needs-you-today"
      data-testid="needs-you-today"
      className="flex scroll-mt-24 flex-col gap-3"
    >
      <h2 id="needs-you-today" className="m-0 type-h3">
        Needs you today
      </h2>

      {list.rows.length === 0 ? (
        <div data-testid="today-clear">
          <EmptyState
            illustration={<Illustration name="all-covered" decorative />}
            message={ALL_CLEAR}
          />
        </div>
      ) : (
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
      )}

      {list.unavailable.length > 0 ? (
        <p data-testid="today-unavailable" className="m-0 text-sm text-fg-muted">
          Couldn&apos;t check {list.unavailable.map((u) => u.title.toLowerCase()).join(", ")} just
          now. Reload the page to try again.
        </p>
      ) : null}
    </section>
  );
}
