"use client";

import { ChevronDown } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { NewInvoiceRoute } from "@/lib/billing/new-invoice";

/** "New invoice" (slice 13.6): one button, and under it each way to make one with when to use it. */
export function NewInvoiceMenu({ routes }: { routes: readonly NewInvoiceRoute[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button className="h-11 rounded-lg px-5" data-testid="new-invoice">
          New invoice
          <ChevronDown aria-hidden strokeWidth={1.75} className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={16}
        aria-label="New invoice"
        className="w-[min(24rem,calc(100vw-2rem))] p-1.5"
      >
        {routes.map((route) => (
          <DropdownMenuItem key={route.id} asChild>
            <Link
              href={route.href}
              prefetch={false}
              data-testid={`new-invoice-${route.id}`}
              className="flex min-h-11 flex-col items-start gap-0.5 px-3 py-2.5 text-foreground no-underline"
            >
              <span className="text-[15px] font-semibold">{route.title}</span>
              <span className="text-sm text-fg-muted">{route.when}</span>
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
