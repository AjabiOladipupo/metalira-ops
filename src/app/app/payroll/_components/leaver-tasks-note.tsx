import Link from "next/link";

import { canSeeArea } from "@/lib/access";
import { personHref } from "@/lib/person-tabs";
import { getStaffParts } from "@/server/identity/staff-parts";
import { loadLeaverTasksOpen } from "@/server/people/checklists-data";
import { peoplePageContext } from "@/server/people/page-context";

/**
 * "2 leaver tasks open" beside a final pay's due date (slice 2.3). For information: no payroll step reads a
 * checklist, and a failed read shows nothing.
 */
export async function LeaverTasksNote({
  workers,
}: {
  workers: readonly { id: string; name: string }[];
}) {
  const ctx = await peoplePageContext();
  if (workers.length === 0 || !canSeeArea(ctx.access, "people")) return null;
  if (!(await getStaffParts(ctx.organisationId)).checklists) return null;
  const open = await loadLeaverTasksOpen(
    ctx.supabase,
    ctx.organisationId,
    workers.map((w) => w.id),
  ).catch(() => new Map<string, number>());
  const with_open = workers.filter((w) => (open.get(w.id) ?? 0) > 0);
  if (with_open.length === 0) return null;
  const total = with_open.reduce((n, w) => n + (open.get(w.id) ?? 0), 0);
  return (
    <p className="m-0 text-sm" data-testid="leaver-tasks">
      {total} leaver {total === 1 ? "task" : "tasks"} open:{" "}
      {with_open.slice(0, 5).map((w, i) => (
        <span key={w.id}>
          {i > 0 ? ", " : ""}
          <Link href={personHref(w.id, "checklists")}>{w.name}</Link>
        </span>
      ))}
      {with_open.length > 5 ? ` and ${with_open.length - 5} more` : ""}. They don&apos;t hold up
      final pay.
    </p>
  );
}
