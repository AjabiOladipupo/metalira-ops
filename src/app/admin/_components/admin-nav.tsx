"use client";

import { Building2, House, ScrollText, ShieldCheck, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { cn } from "@/lib/utils";

type Item = { href: string; label: string; icon: LucideIcon; comingIn?: string };

/** Slice AP.1: the portal's menu. Customers arrives in AP.2 and shows greyed until then. */
const ITEMS: Item[] = [
  { href: "/admin", label: "Overview", icon: House },
  { href: "/admin/customers", label: "Customers", icon: Building2, comingIn: "AP.2" },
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
