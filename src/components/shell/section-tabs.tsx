"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { isItemPage, sectionTabs, type NavGroup } from "@/lib/nav";
import { cn } from "@/lib/utils";

/**
 * The tabs at the top of a section's pages (slice 11.2): Roster, Live attendance and Timesheets
 * under Rota and attendance, and so on. Only the pages the viewer may open (the same filtered
 * groups as the menu), only on the section's own pages, and only for sections of two or more.
 * On a phone the row scrolls sideways instead of wrapping. Hiding a tab never changes access:
 * every page still checks its own roles, areas and module (RouteGate).
 */
export function SectionTabs({ groups }: { groups: NavGroup[] }) {
  const pathname = usePathname();
  const tabs = sectionTabs(groups, pathname);
  if (!tabs) return null;
  return (
    <nav
      aria-label={tabs.label}
      data-testid="section-tabs"
      className="-mx-4 overflow-x-auto px-4 lg:mx-0 lg:px-0"
    >
      <ul className="m-0 flex w-max min-w-full list-none gap-5 border-b border-line p-0">
        {tabs.items.map((item) => {
          const current = isItemPage(item, pathname);
          return (
            <li key={item.href} className="shrink-0">
              <Link
                href={item.href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "-mb-px block border-b-2 pb-2 text-sm font-medium whitespace-nowrap no-underline",
                  current
                    ? "border-foreground text-foreground"
                    : "border-transparent text-fg-muted hover:text-foreground",
                )}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
