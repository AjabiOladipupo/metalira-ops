"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { UnreadBadge, useChatUnread } from "@/components/chat/chat-unread";
import { SETUP_START_PATH } from "@/lib/company";
import {
  activeMenuHref,
  CHAT_NAV_ITEM,
  menuEntries,
  navWhileSetupPending,
  type NavGroup,
} from "@/lib/nav";
import { cn } from "@/lib/utils";

import { NAV_ICONS } from "./nav-icons";

/**
 * The menu (slice 11.2): one link a section (Home, Rota and attendance, People, Pay staff,
 * Clients and billing, Money overview, Settings, and Me for a linked login). A section's own
 * pages are tabs at the top of each of them (SectionTabs). `groups` is already filtered for the
 * viewer's role and the company's switches (navForRole, withMyTime).
 */
export function NavLinks({
  groups: all,
  setupPending = false,
  onNavigate,
}: {
  groups: NavGroup[];
  /** The company hasn't answered the first-day screen: beside it, the parts it asks about are left out. */
  setupPending?: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const groups = setupPending && pathname === SETUP_START_PATH ? navWhileSetupPending(all) : all;
  const active = activeMenuHref(groups, pathname);

  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5">
      {menuEntries(groups).map((entry) => {
        const Icon = NAV_ICONS[entry.icon];
        const isActive = entry.items.some((item) => item.href === active);
        return (
          <Link
            key={entry.href}
            href={entry.href}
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
            {entry.label}
            {entry.href === CHAT_NAV_ITEM.href ? <ChatCount /> : null}
          </Link>
        );
      })}
    </nav>
  );
}

/** Unread messages beside Chat (slice 14.1); the row keeps its height. */
function ChatCount() {
  return <UnreadBadge count={useChatUnread()} className="ml-auto" />;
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
