import { pageSay } from "@/server/identity/company-words";
import { ChevronRight, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { BriefCard } from "@/components/brief/brief-card";
import { LiraOfferCard } from "@/components/home/lira-offer";
import { NeedsYouToday } from "@/components/home/needs-you-today";
import { SetupChecklist } from "@/components/home/setup-checklist";
import { PlaceholderPage } from "@/components/shell/placeholder-page";
import { hasAnyPack } from "@/lib/access";
import { greeting } from "@/lib/brief";
import { liraOfferShows } from "@/lib/home/lira-offer";
import { markBriefSeenAction } from "@/server/brief/actions";
import { managerPageBrief } from "@/server/brief/page";
import { getActiveCompany, pendingSetupHref } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";
import { pausedFeatures } from "@/server/identity/platform-notices";
import { getTodayList } from "@/server/home/page";
import { liraConnected, liraSupervisorsOn } from "@/server/lira/config";
import { liraTestModelActive } from "@/server/lira/test-model";
import { getBillChecklist, getPayrollChecklist, getSetupChecklist } from "@/server/setup/page";

import { DismissChecklist } from "./_components/dismiss-checklist";
import { RouteGate } from "./_shell/slots";

export const metadata: Metadata = { title: "Home" };

/**
 * Home's "Needs you today" (slice 11.1, docs/PHASE_11.md "11.1"): what waits on this person, a
 * count and one button each, from src/server/home/today.ts (their own RLS, their role's rows
 * only). The top bar's bell shows the same number and links here.
 */
async function Today() {
  const [list, session] = await Promise.all([getTodayList(), getPageSession()]);
  return list && session?.active ? (
    <NeedsYouToday list={list} organisationId={session.active.organisationId} />
  ) : null;
}

/** "Your brief is ready" (slice ML.1): one cheap read, no counts, so nothing here waits for it. */
async function MorningBrief() {
  const mine = await managerPageBrief();
  if (mine?.state.state !== "on" || !mine.state.ready || mine.state.stopped || mine.state.seen) {
    return null;
  }
  return (
    <BriefCard
      day={{ userId: mine.userId, organisationId: mine.organisationId, on: mine.state.today }}
      greeting={greeting(mine.name, mine.state.morning)}
      text="Your brief for today is ready."
      href="/app/brief"
      onSeen={markBriefSeenAction}
    />
  );
}

/**
 * The setup checklist (slice 11.5): for the people who set a company up, until every step is done
 * or they hide it. A failed read shows nothing: Home never waits on it or breaks on it. The first
 * checklist Home has starts open and the others are one line each (slice 13.6); each asks the ones
 * before it, which React has already read for this request.
 */
async function Checklist() {
  const checklist = await getSetupChecklist();
  return checklist ? <SetupChecklist checklist={checklist} dismiss={<DismissChecklist />} /> : null;
}

/**
 * "Get ready to bill" (slice 11.7): appears once the company has a client and hasn't posted an
 * invoice, until its steps are done or the person hides it. Its own boundary and a fail-soft
 * loader: a failed read shows nothing, and Home never waits on it.
 */
async function BillChecklist() {
  const [checklist, before] = await Promise.all([getBillChecklist(), getSetupChecklist()]);
  return checklist ? (
    <SetupChecklist
      checklist={checklist}
      title="Get ready to bill"
      testId="bill-checklist"
      itemTestId="bill-item"
      dismiss={<DismissChecklist which="bill" />}
      open={before === null}
    />
  ) : null;
}

/** "Get ready for payroll" (slice 11.7): as the bill checklist, for the people who prepare payroll. */
async function PayrollChecklist() {
  const [checklist, ...before] = await Promise.all([
    getPayrollChecklist(),
    getSetupChecklist(),
    getBillChecklist(),
  ]);
  return checklist ? (
    <SetupChecklist
      checklist={checklist}
      title="Get ready for payroll"
      testId="payroll-checklist"
      itemTestId="payroll-item"
      dismiss={<DismissChecklist which="payroll" />}
      open={before.every((other) => other === null)}
    />
  ) : null;
}

/**
 * Slice 13.6: a quiet card at the end of Home for an owner whose company has Lira off. Only while
 * the owner could turn it on and it would answer: not when Metalira support locked or paused it,
 * nor while no model is connected. The card opens the setting and never switches anything on.
 */
async function LiraOffer() {
  const [session, company] = await Promise.all([getPageSession(), getActiveCompany()]);
  const active = session?.active;
  if (!active || !company) return null;
  const shows = liraOfferShows({
    access: active.access,
    modules: company.modules,
    liraEnabled: company.liraEnabled,
    locked: company.modulesLocked.includes("lira"),
    connected: liraConnected() || (await liraTestModelActive()),
  });
  if (!shows || (await pausedFeatures(active.organisationId)).includes("lira")) return null;
  return (
    <LiraOfferCard
      id={`${active.organisationId}:${session.user.id}`}
      supervisors={liraSupervisorsOn()}
    />
  );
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

/** An owner or admin whose company has not finished setup lands on the first-day screen instead. */
async function Home() {
  const say = await pageSay();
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
      <PlaceholderPage
        href="/app"
        modules={company?.modules}
        billing={company?.sections.billing}
        showEmpty={false}
        say={say}
      />
      <Suspense fallback={null}>
        <MorningBrief />
      </Suspense>
      <Suspense fallback={null}>
        <Checklist />
      </Suspense>
      <Suspense fallback={null}>
        <BillChecklist />
      </Suspense>
      <Suspense fallback={null}>
        <PayrollChecklist />
      </Suspense>
      <Suspense fallback={<TodaySkeleton />}>
        <Today />
      </Suspense>
      <Suspense fallback={null}>
        <LiraOffer />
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
              {say("Mark your team present or clocked out at their {site}.")}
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
