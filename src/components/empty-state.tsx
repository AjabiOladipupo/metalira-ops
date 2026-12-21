import { CircleHelp } from "lucide-react";
import Link from "next/link";

import { helpTitleForSlug } from "@/lib/help/screens";
import { cn } from "@/lib/utils";

/**
 * One sentence saying what goes here, one main action, at most one second action, and a "Help"
 * link, with an optional illustration above (one per screen). Slice LP.2: frosted glass behind the
 * dashed edge; in the app the illustration is the shaded scene (the frame's `fx-figures`).
 *
 * Slice 11.3: every use passes either `action` (the obvious first step, shown only to a person
 * who may take it) or `noAction` (why there is none: the sentence already says who can, or the
 * screen says how to clear a filter). `secondary` is "Import a file" or "Ask Lira" where it fits.
 * `help` is the slug of the manager help page about the screen (content/help/<slug>.md); nothing
 * shows when no page by that name explains a screen. tests/unit/empty-states.test.ts reads every
 * use and fails when one has neither.
 */
export function EmptyState({
  message,
  action,
  secondary,
  help,
  illustration,
  className,
}: {
  message: string;
  action?: React.ReactNode;
  secondary?: React.ReactNode;
  /** Slug of the manager help page, e.g. "add-people". */
  help?: string;
  illustration?: React.ReactNode;
  /** Why this empty state has no main button. Not drawn: the reason is for the code and its test. */
  noAction?: string;
  className?: string;
}) {
  const helpTitle = help ? helpTitleForSlug(help) : null;
  return (
    <div
      className={cn(
        "fx-frost flex flex-col items-center justify-center gap-4 rounded-lg border border-dashed border-line px-6 py-12 text-center",
        className,
      )}
    >
      {illustration}
      <p className="m-0 max-w-md type-body-lg text-fg-muted">{message}</p>
      {action || secondary ? (
        <div
          className="flex flex-wrap items-center justify-center gap-2"
          data-testid="empty-state-actions"
        >
          {action}
          {secondary}
        </div>
      ) : null}
      {help && helpTitle ? (
        <Link
          href={`/app/help/${help}`}
          title={`Help: ${helpTitle}`}
          data-testid="empty-state-help"
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-fg-muted no-underline hover:bg-surface hover:text-foreground"
        >
          <CircleHelp strokeWidth={1.75} className="size-4" aria-hidden />
          Help
        </Link>
      ) : null}
    </div>
  );
}
