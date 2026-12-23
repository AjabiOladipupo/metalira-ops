"use client";

import { ChevronRight } from "lucide-react";
import { useState } from "react";

/**
 * "More" (slice 13.6): the fields most people leave as they are, closed under one line that says
 * what they are set to. Closed is only out of sight: the fields stay in the form, so what they hold
 * is sent and checked as before. `open` is true when one of them is filled in or wrong; the moment
 * it becomes true the part opens, and it never closes by itself.
 */
export function MoreFields({
  open,
  summary,
  children,
}: {
  open: boolean;
  /** What is inside, or what it is set to now. */
  summary: string;
  children: React.ReactNode;
}) {
  const [shown, setShown] = useState(open);
  const [was, setWas] = useState(open);
  if (open !== was) {
    setWas(open);
    if (open) setShown(true);
  }
  return (
    <details
      open={shown}
      onToggle={(event) => {
        // A nested <details> has its own state (toggle doesn't bubble in the DOM; React's does).
        if (event.target === event.currentTarget) setShown(event.currentTarget.open);
      }}
      data-testid="more-fields"
      className="group/more min-w-0"
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm [&::-webkit-details-marker]:hidden">
        <ChevronRight
          strokeWidth={1.75}
          className="size-4 shrink-0 text-fg-muted transition-transform group-open/more:rotate-90"
          aria-hidden
        />
        <span className="min-w-0">
          <span className="font-semibold">More</span>
          <span className="text-fg-muted">: {summary}</span>
        </span>
      </summary>
      <div className="flex flex-col gap-6 pt-3">{children}</div>
    </details>
  );
}
