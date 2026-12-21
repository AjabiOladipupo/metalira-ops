import Link from "next/link";

import { cn } from "@/lib/utils";

/**
 * Ready to bill and Invoices as one place (slice 11.8): in a company that keeps the menu simple,
 * "Ready to bill" has no menu tab of its own, so this small row at the top of both pages joins
 * them, Ready to bill first. The pages and their URLs are unchanged. `tabs` comes from
 * `billingTabs()` (src/lib/nav.ts), which is null unless the viewer may open both.
 */
export function BillingTabs({
  tabs,
  current,
}: {
  tabs: { label: string; href: string }[] | null;
  current: string;
}) {
  if (!tabs) return null;
  return (
    <nav aria-label="Billing steps" data-testid="billing-tabs" className="flex flex-wrap gap-2">
      {tabs.map((tab) => (
        <Link
          key={tab.href}
          href={tab.href}
          aria-current={tab.href === current ? "page" : undefined}
          className={cn(
            "inline-flex h-9 items-center rounded-lg border px-3 text-[13px]",
            tab.href === current ? "border-foreground font-semibold" : "border-line text-fg-muted",
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
