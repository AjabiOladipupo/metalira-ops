"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { Button } from "@/components/ui/button";

/**
 * "Refresh" on My hours (slice MC.2): reads the page again, which rebuilds the linked record's own
 * days from its clock-ins first (refresh_timesheet_lines for that record only).
 */
export function RefreshButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="outline"
      disabled={pending}
      aria-disabled={pending}
      onClick={() => start(() => router.refresh())}
      data-testid="my-hours-refresh"
    >
      {pending ? "Refreshing…" : "Refresh"}
    </Button>
  );
}
