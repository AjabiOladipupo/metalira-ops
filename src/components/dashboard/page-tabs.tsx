import Link from "next/link";

import { cn } from "@/lib/utils";

/**
 * Tabs inside one page (slice 13.4): the daily work first, its set-up in a tab of its own. Plain
 * links, so each tab has an address.
 */
export function PageTabs({
  label,
  tabs,
  current,
}: {
  label: string;
  tabs: readonly { id: string; label: string; href: string }[];
  current: string;
}) {
  return (
    <nav aria-label={label} data-testid="page-tabs" className="flex flex-wrap gap-2">
      {tabs.map((tab) => (
        <Link
          key={tab.id}
          href={tab.href}
          aria-current={tab.id === current ? "page" : undefined}
          className={cn(
            "inline-flex h-11 items-center rounded-lg border px-4 text-sm no-underline",
            tab.id === current
              ? "border-foreground font-semibold text-foreground"
              : "border-line text-fg-muted hover:text-foreground",
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
