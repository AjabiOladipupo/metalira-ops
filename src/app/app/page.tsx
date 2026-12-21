import { ChevronRight, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { NeedsYouToday } from "@/components/home/needs-you-today";
import { PlaceholderPage } from "@/components/shell/placeholder-page";
import { hasAnyPack } from "@/lib/access";
import { getActiveCompany, pendingSetupHref } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";
import { getTodayList } from "@/server/home/today";

import { RouteGate } from "./_shell/slots";

export const metadata: Metadata = { title: "Home" };

/**
 * Home's "Needs you today" (slice 11.1, docs/PHASE_11.md "11.1"): what waits on this person, a
 * count and one button each, from src/server/home/today.ts (their own RLS, their role's rows
 * only). The top bar's bell shows the same number and links here.
 */
async function Today() {
  const list = await getTodayList();
  return list ? <NeedsYouToday list={list} /> : null;
}

/** Holds the list's place while its reads run. */
function TodaySkeleton() {
  return (
    <section aria-busy="true" aria-label="Needs you today" className="flex flex-col gap-3">
      <span aria-hidden className="h-7 w-40 rounded-md bg-surface" />
      <span aria-hidden className="h-[4.5rem] rounded-xl border border-line" />
      <span aria-hidden className="h-[4.5rem] rounded-xl border border-line" />
    </section>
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
  return (
    <>
      <PlaceholderPage href="/app" modules={company?.modules} showEmpty={false} />
      <Suspense fallback={<TodaySkeleton />}>
        <Today />
      </Suspense>
      {crew ? (
        <Link
          href="/m/crew"
          data-testid="crew-link"
          className="flex min-h-14 items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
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
