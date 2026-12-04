import Link from "next/link";

import { StatusDot } from "@/components/status";
import { Button } from "@/components/ui/button";

import { plural } from "./display";

/**
 * The badge in the People header (slice L2.18): how many probations end within 14 days or are
 * past their end date with no decision. Managers have no inbox yet, so this and the reminder
 * email are how HR hears about them.
 */
export function ProbationDueLink({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <Button asChild variant="outline" className="h-10 rounded-lg">
      <Link href="/app/people/probation" data-testid="probation-due-badge">
        <StatusDot tone="action" />
        {plural(count, "probation", "probations")} to decide
      </Link>
    </Button>
  );
}
