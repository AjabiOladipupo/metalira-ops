import { Bell } from "lucide-react";
import Link from "next/link";

import { bellBadge, bellLabel } from "@/lib/home/today";
import { cn } from "@/lib/utils";

/**
 * The top bar's bell (slice 11.1): the number of things that need this person today, linking to
 * Home's "Needs you today" list. A link, so it works without script and from any page; the
 * button-sized 44px target and the label say the count for a screen reader. `total` is null
 * while it loads or when it couldn't be read: the bell is then plain, never a wrong zero.
 */
export function TodayBell({ total }: { total: number | null }) {
  const badge = total === null ? null : bellBadge(total);
  return (
    <Link
      href="/app#today"
      aria-label={total === null ? "Needs you today" : bellLabel(total)}
      data-testid="today-bell"
      className={cn(
        "relative inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-line bg-background text-foreground no-underline transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal",
      )}
    >
      <Bell strokeWidth={1.75} className="size-[18px]" aria-hidden />
      {badge ? (
        <span
          aria-hidden
          data-testid="today-bell-count"
          className="absolute -top-1.5 -right-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-signal px-1 text-[11px] leading-none font-semibold text-white tabular-nums"
        >
          {badge}
        </span>
      ) : null}
    </Link>
  );
}
