"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { activeNavHref, type NavGroup } from "@/lib/nav";
import { cn } from "@/lib/utils";

import { NAV_ICONS } from "./nav-icons";

/**
 * Sidebar links grouped as Home · Workforce · Payroll · Business · Revenue · Settings.
 * `groups` is already filtered for the viewer's role (navForRole).
 */
export function NavLinks({ groups, onNavigate }: { groups: NavGroup[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  const active = activeNavHref(pathname);

  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5">
      {groups.map((group) => (
        <div key={group.label ?? "top"} className="flex flex-col gap-0.5">
          {group.label ? (
            <div className="px-3 pt-3.5 pb-1.5 type-label text-fg-muted">{group.label}</div>
          ) : null}
          {group.items.map((item) => {
            const Icon = NAV_ICONS[item.icon];
            // Pages outside NAV (My time, slice MC.1) light up on their own route.
            const isActive =
              item.href === active ||
              (active === undefined &&
                (pathname === item.href || pathname.startsWith(`${item.href}/`)));
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium no-underline transition-colors",
                  isActive
                    ? "bg-surface text-signal"
                    : "text-foreground hover:bg-surface hover:text-foreground",
                )}
              >
                <Icon className="size-[18px]" strokeWidth={1.75} aria-hidden />
                {item.label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/** Placeholder rows while the role-filtered nav loads. */
export function NavSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-1.5 px-3 pt-1">
      {Array.from({ length: 6 }, (_, i) => (
        <span key={i} className="h-8 rounded-md bg-surface" />
      ))}
    </div>
  );
}
