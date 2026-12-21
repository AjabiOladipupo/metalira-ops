import { Check } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import type { Checklist } from "@/lib/setup/checklist";
import { cn } from "@/lib/utils";

/**
 * Home's setup checklist (slice 11.5, docs/PHASE_11.md "11.5"): a card above "Needs you today"
 * for the people who set a company up. Each step opens the real form; a step is ticked only when
 * the company really has the thing (a count of rows, never a click). The card goes by itself when
 * every step is done, and a person may hide it for good.
 */
export function SetupChecklist({
  checklist,
  dismiss,
}: {
  checklist: Checklist;
  /** The "Hide this checklist" control (a client component that calls the server action). */
  dismiss: React.ReactNode;
}) {
  const { items, done, total, next, guide } = checklist;
  return (
    <section
      aria-labelledby="setup-checklist-title"
      data-testid="setup-checklist"
      className="flex flex-col gap-4 rounded-xl border border-line p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="setup-checklist-title" className="m-0 type-h3">
          Set up your company
        </h2>
        <p data-testid="setup-checklist-count" className="m-0 text-sm text-fg-muted tabular-nums">
          {done} of {total} done
        </p>
      </div>
      <div
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="h-1.5 overflow-hidden rounded-full bg-surface"
      >
        <div
          className="h-full rounded-full bg-foreground"
          style={{ width: `${Math.round((done / total) * 100)}%` }}
        />
      </div>

      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {items.map((item) => {
          const isNext = item.key === next.key;
          return (
            <li
              key={item.key}
              data-testid={`setup-item-${item.key}`}
              data-done={item.done ? "true" : "false"}
              className={cn(
                "flex flex-col gap-3 rounded-lg px-3 py-3 sm:flex-row sm:items-center sm:gap-4",
                isNext ? "bg-surface" : null,
              )}
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <span
                  aria-hidden
                  className={cn(
                    "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full",
                    item.done
                      ? "bg-foreground text-background"
                      : "border-[1.5px] border-fg-muted text-transparent",
                  )}
                >
                  <Check strokeWidth={2.5} className="size-3.5" />
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className={cn("font-semibold", item.done ? "text-fg-muted" : null)}>
                    {item.title}
                    {item.done ? <span className="sr-only">, done</span> : null}
                  </span>
                  {item.done ? null : <span className="text-sm text-fg-muted">{item.detail}</span>}
                </span>
              </div>
              {item.done ? null : (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 sm:justify-end">
                  {item.alt ? (
                    <Link href={item.alt.href} className="text-sm">
                      {item.alt.label}
                    </Link>
                  ) : null}
                  <Button
                    asChild
                    variant={isNext ? "default" : "outline"}
                    className="h-11 w-full sm:w-auto"
                  >
                    <Link href={item.href}>
                      {isNext ? "Start" : "Open"}
                      <span className="sr-only"> {item.title}</span>
                    </Link>
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {guide ? (
        <div
          data-testid="setup-guide"
          className="flex flex-col gap-1 rounded-lg border border-line px-3 py-3"
        >
          <p className="m-0 font-semibold">An example setup for your company</p>
          <p className="m-0 text-sm text-fg-muted">{guide.summary}</p>
          <Link href={guide.href} className="w-fit text-sm">
            {guide.title}
          </Link>
        </div>
      ) : null}

      {dismiss}
    </section>
  );
}
