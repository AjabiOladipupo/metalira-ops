"use client";

import { Bell } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { bellState } from "@/lib/home/today";
import { cn } from "@/lib/utils";

/**
 * The top bar's bell (slice 11.1): a link to Home's "Needs you today" list that, on Home, carries
 * the number of things waiting. Home already read the list under the person's own RLS, so Home
 * hands the bell its result (`PublishToday`); the bell never runs the reads itself, so no other
 * /app page pays for them. Everywhere else the bell is plain: a link, no number, because a number
 * that wasn't read just now (the shell is not redrawn after an action, so it would go stale) is
 * worse than none. A list with any read that failed, or none, also leaves it plain, and its
 * label then never says "nothing waiting". A link, so it works without script.
 */
interface Published {
  label: string;
  badge: string | null;
}

const BellContext = createContext<{
  published: Published | null;
  publish: (value: Published | null) => void;
} | null>(null);

/** Wraps the manager shell so Home can reach the bell; draws nothing itself. */
export function TodayBellProvider({ children }: { children: ReactNode }) {
  const [published, setPublished] = useState<Published | null>(null);
  const value = useMemo(() => ({ published, publish: setPublished }), [published]);
  return <BellContext.Provider value={value}>{children}</BellContext.Provider>;
}

/** Rendered by Home with what it read; clears itself when Home goes away. */
export function PublishToday({ label, badge }: Published) {
  const context = useContext(BellContext);
  const publish = context?.publish;
  useEffect(() => {
    publish?.({ label, badge });
    return () => publish?.(null);
  }, [publish, label, badge]);
  return null;
}

/** The bell's look and link, with no hooks: the Suspense fallback and what `TodayBell` draws. */
export function BellLink({ label, badge }: Published) {
  return (
    <Link
      href="/app#today"
      aria-label={label}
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

/** The plain bell: what the page shows before the client reads the path, and the Suspense fallback. */
export function TodayBellFallback() {
  return <BellLink {...bellState(null)} />;
}

/**
 * The bell for a Home that has not read the list (or any other page): plain. It reads the path,
 * which cacheComponents requires to sit inside a Suspense boundary on a prerendered route, so
 * render it through `BellSlot` (src/app/app/_shell/slots.tsx), never bare.
 */
export function TodayBell() {
  const pathname = usePathname();
  const published = useContext(BellContext)?.published ?? null;
  const shown = pathname === "/app" ? (published ?? bellState(null)) : bellState(null);
  return <BellLink {...shown} />;
}
