"use client";

import { CircleHelp } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { helpForPath } from "@/lib/help/screens";
import { cn } from "@/lib/utils";

/**
 * "Help" in a page header (slice 11.4): opens the help page that explains this screen, found from
 * the screens each page in content/help/ names. Nothing shows on a screen no page explains.
 */
export function HelpLink({ className }: { className?: string }) {
  const pathname = usePathname();
  const help = pathname ? helpForPath(pathname) : null;
  if (!help) return null;
  return (
    <Link
      href={`/app/help/${help.slug}`}
      title={`Help: ${help.title}`}
      data-testid="page-help-link"
      className={cn(
        "inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-fg-muted no-underline hover:bg-surface hover:text-foreground",
        className,
      )}
    >
      <CircleHelp strokeWidth={1.75} className="size-4" aria-hidden />
      Help
    </Link>
  );
}
