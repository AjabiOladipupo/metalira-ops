"use client";

import { CircleHelp, KeyRound, LogOut, User } from "lucide-react";
import Link from "next/link";
import { useTransition } from "react";

import { forgetOthersAlerts } from "@/components/alerts/this-device";
import { endChat, mayEndChat } from "@/components/chat/chat-session";
import { PhotoFace } from "@/components/profile-photo";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { companyTab } from "@/lib/company-tab";
import { accountInitials } from "@/lib/people";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface UserMenuProps {
  name: string | null;
  email: string;
  roleLabel: string | null;
  /** Their own profile picture (a short-lived link); initials without one. */
  photo?: string | null;
  signOutAction: () => Promise<void>;
}

/** One's picture or initials, opening: who is signed in, their role, help, the theme choice and sign out. */
export function UserMenu({ name, email, roleLabel, photo, signOutAction }: UserMenuProps) {
  const [pending, startTransition] = useTransition();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Account menu"
          className="flex size-11 items-center justify-center rounded-full bg-action text-[13px] font-semibold text-on-action"
        >
          {photo ? (
            <PhotoFace src={photo} size={44} />
          ) : (
            accountInitials(name?.trim() || email) || (
              <User strokeWidth={1.75} className="size-[18px]" aria-hidden />
            )
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto max-w-80 min-w-64">
        <DropdownMenuLabel className="flex flex-col gap-0.5 font-normal">
          <span className="truncate text-sm font-semibold text-foreground">{name ?? email}</span>
          {name ? <span className="truncate text-xs text-fg-muted">{email}</span> : null}
          {roleLabel ? <span className="text-xs text-fg-muted">{roleLabel}</span> : null}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {/* Slice GS.1: the ways this person signs in (password, Google, email link). */}
        <DropdownMenuItem asChild className="text-foreground no-underline">
          <Link href="/app/settings/account">
            <KeyRound strokeWidth={1.75} />
            Your account
          </Link>
        </DropdownMenuItem>
        {/* Slice 11.4: short task pages for every screen, readable by any manager. */}
        <DropdownMenuItem asChild className="text-foreground no-underline">
          <Link href="/app/help" data-testid="user-menu-help">
            <CircleHelp strokeWidth={1.75} />
            Help
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <div className="px-2 py-1.5">
          <span className="mb-2 block type-label text-fg-muted">Theme</span>
          <ThemeToggle />
        </div>
        <DropdownMenuSeparator />
        {/* Called directly: a submit button inside the menu would unmount before submitting. */}
        <DropdownMenuItem
          disabled={pending}
          onSelect={() => {
            if (!mayEndChat()) return;
            endChat();
            // Slice 14.5: the sign-in page does it again, in case this one closes first.
            void forgetOthersAlerts(null).catch(() => {});
            startTransition(() => companyTab.leave(signOutAction));
          }}
        >
          <LogOut strokeWidth={1.75} />
          {pending ? "Signing out…" : "Sign out"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Shown while the session loads: the same button, with nothing behind it yet. */
export function UserMenuFallback() {
  return (
    <span
      aria-hidden
      className="flex size-11 items-center justify-center rounded-full bg-action text-on-action"
    >
      <User strokeWidth={1.75} className="size-[18px]" />
    </span>
  );
}
