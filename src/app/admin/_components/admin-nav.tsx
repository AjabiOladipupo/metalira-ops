"use client";

import {
  Building2,
  House,
  LifeBuoy,
  Megaphone,
  ScrollText,
  ServerCog,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { cn } from "@/lib/utils";

type Item = { href: string; label: string; icon: LucideIcon; comingIn?: string };

/** Slice AP.1: the portal's menu (Customers from AP.2). An item with `comingIn` shows greyed. */
const ITEMS: Item[] = [
  { href: "/admin", label: "Overview", icon: House },
  { href: "/admin/customers", label: "Customers", icon: Building2 },
  // Slice AP.5: owner and support admins (the page sends anyone else to the overview).
  { href: "/admin/support", label: "Support desk", icon: LifeBuoy },
  // Slice AP.4.
  { href: "/admin/system", label: "System", icon: ServerCog },
  { href: "/admin/announcements", label: "Announcements", icon: Megaphone },
  { href: "/admin/admins", label: "Admins", icon: ShieldCheck },
  { href: "/admin/activity", label: "Activity", icon: ScrollText },
];

export function AdminNav({ layout }: { layout: "side" | "top" }) {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Admin"
      className={cn(
        "flex gap-0.5",
        layout === "side" ? "flex-col" : "flex-wrap items-center gap-x-1 gap-y-1",
      )}
    >
      {ITEMS.map((item) => {
        const Icon = item.icon;
        const active =
          item.href === "/admin"
            ? pathname === "/admin"
            : pathname === item.href || pathname.startsWith(`${item.href}/`);
        const body = (
          <>
            <Icon className="size-[18px]" strokeWidth={1.75} aria-hidden />
            {item.label}
          </>
        );
        const base =
          "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium no-underline";
        if (item.comingIn) {
          return (
            <span
              key={item.href}
              aria-disabled="true"
              title={`Arrives in ${item.comingIn}`}
              className={cn(base, "cursor-not-allowed text-fg-muted opacity-60")}
            >
              {body}
            </span>
          );
        }
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              base,
              "transition-colors",
              active ? "bg-surface text-signal" : "text-foreground hover:bg-surface",
            )}
          >
            {body}
          </Link>
        );
      })}
    </nav>
  );
}
