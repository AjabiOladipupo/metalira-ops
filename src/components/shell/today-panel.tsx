import { ChevronRight, X } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { ALL_CLEAR, bellLabel, couldntCheck, isAllClear, type TodayList } from "@/lib/home/today";

/**
 * What the bell opens (docs/PHASE_11.md "Bell panel"): the same "Needs you today" rows as Home,
 * each one tap target that goes to the row's own screen and closes the panel. `list` is null while
 * it is being read. No hooks, so every state is tested as it draws.
 */
export function TodayPanel({
  list,
  titleId,
  onRetry,
  onClose,
}: {
  list: TodayList | null;
  titleId: string;
  onRetry: () => void;
  onClose: () => void;
}) {
  const problem = list && couldntCheck(list);
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <h2 id={titleId} className="m-0 pl-2 font-display text-lg font-semibold">
          Needs you today
        </h2>
        <Button
          variant="ghost"
          size="icon"
          className="size-11"
          aria-label="Close"
          onClick={onClose}
        >
          <X strokeWidth={1.75} className="size-5" aria-hidden />
        </Button>
      </div>

      {/* Said to a screen reader as the list arrives; the rows themselves are read one by one. */}
      <p role="status" className="sr-only">
        {list === null
          ? "Checking what needs you."
          : (problem ?? (isAllClear(list) ? ALL_CLEAR : bellLabel(list.total)))}
      </p>

      {list === null ? (
        <div data-testid="bell-loading" aria-hidden className="flex flex-col gap-2 p-2">
          <span className="h-14 rounded-lg bg-surface" />
          <span className="h-14 rounded-lg bg-surface" />
          <span className="h-14 rounded-lg bg-surface" />
        </div>
      ) : (
        <>
          {isAllClear(list) ? (
            <p data-testid="bell-clear" className="m-0 px-2 pt-1 pb-3 text-sm text-fg-muted">
              {ALL_CLEAR}
            </p>
          ) : null}

          {list.rows.length > 0 ? (
            <ul className="m-0 flex list-none flex-col p-0">
              {list.rows.map((row) => (
                <li key={row.key} className="border-t border-line first:border-t-0">
                  <Link
                    href={row.action.href}
                    data-testid={`bell-${row.key}`}
                    onClick={onClose}
                    className="flex min-h-11 items-center gap-3 rounded-lg px-2 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-signal"
                  >
                    <span className="min-w-12 shrink-0 text-center font-display text-xl leading-none font-semibold tabular-nums">
                      {row.figure}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="font-semibold">{row.title}</span>
                      <span className="text-sm text-fg-muted tabular-nums">{row.sentence}</span>
                      <span className="text-sm font-medium text-signal">{row.action.label}</span>
                    </span>
                    <ChevronRight
                      strokeWidth={1.75}
                      className="size-4 shrink-0 text-fg-muted"
                      aria-hidden
                    />
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}

          {problem ? (
            <div data-testid="bell-problem" className="flex flex-col items-start gap-3 p-2">
              <p className="m-0 text-sm text-fg-muted">{problem}</p>
              <Button variant="outline" className="h-11" onClick={onRetry}>
                Try again
              </Button>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}
