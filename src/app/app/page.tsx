import { ChevronRight, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { canSeeArea, hasAnyPack } from "@/lib/access";
import { PlaceholderPage } from "@/components/shell/placeholder-page";
import { AGEING_BUCKET_LABEL, oldestOverdueBucket } from "@/lib/billing/ageing";
import { formatNaira } from "@/lib/money";
import { taskCounts } from "@/lib/project-tasks";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadAgeing } from "@/server/business/collections/ageing-data";
import { AGEING_READERS } from "@/server/business/collections/reminders";
import { organisationToday } from "@/server/business/contracts-data";
import { getActiveCompany, pendingSetupHref } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";
import { loadMyTasks } from "@/server/projects/tasks";

import { RouteGate } from "./_shell/slots";

export const metadata: Metadata = { title: "Home" };

/**
 * The Main board's "Overdue invoices" tile (slice 6.8): "₦2,140,000 · 2 invoices · 31–60 days",
 * the oldest overdue bucket that holds money. Owner, admin and Finance (who read Collections).
 */
async function OverdueTile({ organisationId }: { organisationId: string }) {
  const supabase = await createServerSupabase();
  const today = await organisationToday(supabase, organisationId);
  let line: string;
  try {
    const { ageing } = await loadAgeing(supabase, organisationId, { today });
    const oldest = oldestOverdueBucket(ageing.totals);
    line =
      ageing.overdue.count === 0
        ? "Nothing overdue."
        : `${formatNaira(ageing.overdue.kobo, { whole: true })} · ${ageing.overdue.count} ${ageing.overdue.count === 1 ? "invoice" : "invoices"}${oldest ? ` · oldest ${AGEING_BUCKET_LABEL[oldest]}` : ""}`;
  } catch {
    line = "Couldn't read the balances. Reload the page.";
  }
  return (
    <Link
      href="/app/collections/ageing"
      data-testid="overdue-tile"
      className="mx-4 mt-4 flex min-h-14 items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground md:mx-8"
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-semibold">Overdue invoices</span>
        <span className="text-[13px] text-fg-muted tabular-nums">{line}</span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/**
 * "My tasks" (slice 8.1): the person's own open project tasks and how many are past their
 * deadline, linking to /app/my-tasks. Shown only while they have an open task.
 */
async function MyTasksTile({ organisationId }: { organisationId: string }) {
  const supabase = await createServerSupabase();
  let counts: { open: number; overdue: number };
  try {
    const [tasks, today] = await Promise.all([
      loadMyTasks(supabase, organisationId),
      organisationToday(supabase, organisationId),
    ]);
    counts = taskCounts(tasks, today);
  } catch {
    return null;
  }
  if (counts.open === 0) return null;
  return (
    <Link
      href="/app/my-tasks"
      data-testid="my-tasks-tile"
      className="mx-4 mt-4 flex min-h-14 items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground md:mx-8"
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-semibold">My tasks</span>
        <span className="text-[13px] text-fg-muted tabular-nums">
          {counts.open} open{counts.overdue > 0 ? ` · ${counts.overdue} overdue` : ""}
        </span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** An owner or admin whose company has not finished setup lands on the wizard instead. */
async function Home() {
  const setupHref = await pendingSetupHref();
  if (setupHref) redirect(setupHref);
  const [company, session] = await Promise.all([getActiveCompany(), getPageSession()]);
  // Line managers clock in their crew from the worker app (slice 3.6).
  const crew =
    !!session?.active &&
    hasAnyPack(session.active.access, ["line_manager"]) &&
    company?.modules.shifts !== false;
  const active = session?.active ?? null;
  // CR.4: a role that hides Collections doesn't get its tile either.
  const readsOverdue =
    active !== null &&
    hasAnyPack(active.access, AGEING_READERS) &&
    canSeeArea(active.access, "collections");
  return (
    <>
      {readsOverdue ? <OverdueTile organisationId={active.organisationId} /> : null}
      {active !== null && canSeeArea(active.access, "projects") ? (
        <MyTasksTile organisationId={active.organisationId} />
      ) : null}
      {crew ? (
        <Link
          href="/m/crew"
          data-testid="crew-link"
          className="mx-4 mt-4 flex min-h-14 items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground md:mx-8"
        >
          <Users strokeWidth={1.75} className="size-5 shrink-0" aria-hidden />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-semibold">Clock in crew</span>
            <span className="text-[13px] text-fg-muted">
              Mark your team present or clocked out at their site.
            </span>
          </span>
          <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
        </Link>
      ) : null}
      <PlaceholderPage href="/app" modules={company?.modules} />
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app">
      <Home />
    </RouteGate>
  );
}
