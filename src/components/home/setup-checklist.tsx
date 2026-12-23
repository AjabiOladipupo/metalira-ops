import { Check, ChevronRight } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import type { CardChecklist } from "@/lib/setup/later-checklists";
import { cn } from "@/lib/utils";

/**
 * A Home checklist card (slice 11.5, docs/PHASE_11.md "11.5"; reused by 11.7's "Get ready to bill"
 * and "Get ready for payroll"): a card above "Needs you today"
 * for the people who set a company up. Each step opens the real form; a step is ticked only when
 * the company really has the thing (a count of rows, never a click). The card goes by itself when
 * every step is done, and a person may hide it for good.
 *
 * Slice 13.6: one is open at a time. Each is a `<details>` of one group, so the browser closes the
 * others when one opens, with no script; a closed one is a line with its name and progress.
 */
export function SetupChecklist({
  checklist,
  dismiss,
  title = "Set up your company",
  testId = "setup-checklist",
  itemTestId = "setup-item",
  open = true,
}: {
  checklist: CardChecklist;
  /** The "Hide this checklist" control (a client component that calls the server action). */
  dismiss: React.ReactNode;
  title?: string;
  /** The card's test id; its count is `<testId>-count`. */
  testId?: string;
  /** Each item's test id is `<itemTestId>-<key>`. */
  itemTestId?: string;
  /** Whether it starts open: Home opens the first one it has. */
  open?: boolean;
}) {
  const { items, done, total, next, guide, wayBack, words } = checklist;
  return (
    <section
      aria-labelledby={`${testId}-title`}
      data-testid={testId}
      className="rounded-xl border border-line"
    >
      <details name="home-checklist" open={open} className="group">
        <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-xl px-4 py-3 sm:px-5 [&::-webkit-details-marker]:hidden">
          <ChevronRight
            strokeWidth={1.75}
            className="size-5 shrink-0 text-fg-muted transition-transform group-open:rotate-90"
            aria-hidden
          />
          <h2 id={`${testId}-title`} className="m-0 min-w-0 flex-1 type-h3">
            {title}
          </h2>
          <span
            data-testid={`${testId}-count`}
            className="shrink-0 text-sm text-fg-muted tabular-nums"
          >
            {done} of {total} done
          </span>
        </summary>
        <div className="flex flex-col gap-4 px-4 pb-4 sm:px-5 sm:pb-5">
          <div
            role="progressbar"
            aria-label={`${title}, progress`}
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
                  data-testid={`${itemTestId}-${item.key}`}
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
                        {item.advisory ? (
                          <span className="font-normal text-fg-muted"> (optional)</span>
                        ) : null}
                        {item.done ? <span className="sr-only">, done</span> : null}
                      </span>
                      {item.done ? null : (
                        <span className="text-sm text-fg-muted">{item.detail}</span>
                      )}
                      {item.people && !item.done ? (
                        <span
                          data-testid={`${itemTestId}-${item.key}-people`}
                          className="flex flex-wrap items-center gap-x-3 text-sm text-fg-muted"
                        >
                          {item.people.links.map((person) => (
                            <Link
                              key={person.href}
                              href={person.href}
                              className="inline-flex min-h-11 items-center sm:min-h-0"
                            >
                              {person.label}
                            </Link>
                          ))}
                          {item.people.more > 0 ? <span>and {item.people.more} more</span> : null}
                        </span>
                      ) : item.note ? (
                        <span
                          data-testid={`${itemTestId}-${item.key}-note`}
                          className="text-sm text-fg-muted"
                        >
                          {item.note}
                        </span>
                      ) : null}
                      {item.hint && !item.done ? (
                        <span
                          data-testid={`${itemTestId}-${item.key}-hint`}
                          className="text-sm text-fg-muted"
                        >
                          {item.hint}
                        </span>
                      ) : null}
                    </span>
                  </div>
                  {item.done || !item.href ? null : (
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
                        <Link href={item.people?.links[0]?.href ?? item.href}>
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

          {wayBack ? (
            <p data-testid="setup-way-back" className="m-0 text-sm text-fg-muted">
              {wayBack.text} <Link href={wayBack.href}>{wayBack.label}</Link>
            </p>
          ) : null}

          {words ? (
            <p data-testid="setup-words" className="m-0 text-sm text-fg-muted">
              Branch, outlet or plant? <Link href={words.href}>Choose the words the app uses</Link>
            </p>
          ) : null}

          {dismiss}
        </div>
      </details>
    </section>
  );
}
