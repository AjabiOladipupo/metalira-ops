"use client";

import { ChevronDown, UserPlus } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { addPeopleWays } from "@/lib/add-people";

/** "Add or invite" on People (slice 13.5): each way in, with a line on when to use it. */
export function AddPeopleMenu({ ways }: { ways: ReturnType<typeof addPeopleWays> }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button className="h-10 rounded-lg" data-testid="add-or-invite">
          <UserPlus strokeWidth={1.75} aria-hidden />
          Add or invite
          <ChevronDown strokeWidth={1.75} aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={16}
        className="w-[min(24rem,calc(100vw-2rem))]"
      >
        {ways.map(({ way, label, when, href }) => (
          <DropdownMenuItem key={way} asChild>
            <Link
              href={href}
              prefetch={false}
              className="flex min-h-14 flex-col items-start gap-0.5 px-3 py-2 text-foreground no-underline"
            >
              <span className="text-[15px] font-semibold">{label}</span>
              <span className="text-[13px] text-fg-muted">{when}</span>
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
