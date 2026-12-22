import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { isSoleOwnerOption } from "@/lib/sole-owner-link";
import { formatShiftHours, formatShortDay, timeIn } from "@/lib/roster";
import { createServerSupabase } from "@/lib/supabase/server";
import { currentShift } from "@/server/workforce/clock-data";
import { getPageSession } from "@/server/identity/session";
import {
  loadMyManagerClockLinks,
  loadSoleOwnerLinkOption,
} from "@/server/people/manager-clock-links";
import { currentAppNotice } from "@/server/workforce/app-notice";
import { MY_TIME_DAYS_AHEAD, loadMyTime } from "@/server/workforce/my-time";

import { SoleOwnerLinkPanel } from "../people/_components/sole-owner-link-panel";
import { MyIdCardSection } from "./my-id-card-section";
import { RouteGate } from "../_shell/slots";
import { MyClock } from "./my-clock";
import { AppNoticeCard, NoticeCard } from "./notice-card";

export const metadata: Metadata = { title: "My time" };

const PATH = "/app/my-time";

function Card({
  title,
  children,
  testId,
}: {
  title: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4 sm:p-5"
      data-testid={testId}
    >
      <h2 className="m-0 type-h3">{title}</h2>
      {children}
    </section>
  );
}

/**
 * My time (slice MC.1, owner decision 2): for a manager login linked to their own employee
 * record. Today's shifts and clock-ins, Clock in or Clock out (location and selfie, online only,
 * the worker app's checks), and published shifts for the next 14 days. The location and selfie
 * notices show before the first clock-in. A login that isn't linked sees how to get linked, and
 * any link waiting for them.
 */
async function MyTimePage() {
  const say = await pageSay();
  const session = await getPageSession();
  const active = session?.active;
  if (!session || !active) return null;
  const supabase = await createServerSupabase();
  const view = await loadMyTime(supabase, active.organisationId, session.user.id);

  if (!view) {
    const [waiting, soleOwner] = await Promise.all([
      loadMyManagerClockLinks(supabase),
      // Slice MC.3: the company's only owner links their own record here (null for others).
      isOwner(active.access)
        ? loadSoleOwnerLinkOption(supabase, active.organisationId)
        : Promise.resolve(null),
    ]);
    const solo = soleOwner && isSoleOwnerOption(soleOwner) ? soleOwner : null;
    return (
      <>
        <PageHeader title="My time" description="Clock in and out for your own day." />
        <Card title="Your login isn't linked" testId="my-time-unlinked">
          <p className="m-0 text-sm">
            {solo
              ? say`If you are also {an employee} of ${active.organisationName}, link your owner login to your {employee|adj} record. Then you see your shifts and clock in here.`
              : say`If you are also {an employee} of ${active.organisationName}, ask HR to link your manager login to your {employee|adj} record. Then you see your shifts and clock in here.`}
          </p>
          {solo ? <SoleOwnerLinkPanel option={solo} /> : null}
          {waiting.length > 0 ? (
            <p className="m-0 text-sm">
              <Link href={`${PATH}/link`}>
                {waiting.length === 1 ? "1 link is" : `${waiting.length} links are`} waiting for you
              </Link>
            </p>
          ) : null}
        </Card>
      </>
    );
  }

  const { clock, timeZone, today } = view;
  const shift = currentShift(clock.shifts, view.nowMs);
  const todayShifts = clock.shifts.filter(
    (s) =>
      new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(s.startsAt)) === today ||
      s === shift,
  );
  const unread = view.consents.filter((c) => c.acceptedAt === null).map((c) => c.kind);
  const clockedIn = clock.lastPunch?.open ?? false;
  const upcoming = view.upcoming.filter((s) => s.date > today);

  return (
    <>
      <PageHeader
        title="My time"
        description="Your shifts, and clock in and out for your own day."
      />
      <Suspense fallback={null}>
        <MyIdCardSection />
      </Suspense>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Today" testId="my-time-today">
          {todayShifts.length === 0 ? (
            <p className="m-0 text-sm text-fg-muted">No shift today.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {todayShifts.map((s) => (
                <li
                  key={s.assignmentId}
                  className="flex flex-col gap-0.5 rounded-lg bg-surface p-3"
                >
                  <span className="text-sm font-semibold">
                    {formatShiftHours(s.startsAt, s.endsAt, timeZone)}
                  </span>
                  <span className="text-sm text-fg-muted">
                    {s.postName} at {s.siteName}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {view.todayPunches.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="my-time-punches">
              {view.todayPunches.map((p) => (
                <li key={p.recordedAt} className="text-sm">
                  {p.kind === "in" ? "Clocked in" : "Clocked out"} at{" "}
                  {timeIn(p.recordedAt, timeZone)}
                  {p.geofence === "outside" || p.geofence === "near"
                    ? say(" · outside the {site}, sent for review")
                    : ""}
                </li>
              ))}
            </ul>
          ) : null}
        </Card>

        <Card title={clockedIn ? "Clock out" : "Clock in"} testId="my-time-clock">
          {view.clock.left ? (
            <p className="m-0 text-sm">You have left this company, so you can&apos;t clock in.</p>
          ) : !clock.shiftsEnabled ? (
            <p className="m-0 text-sm">Clock-in is switched off for your company.</p>
          ) : !clock.attendance.clock ? (
            <p className="m-0 text-sm" data-testid="my-time-attendance-off">
              You don&apos;t need to clock in. Clocking in is switched off for you, so you have no
              shifts or hours here. Your leave and pay are as usual.
            </p>
          ) : unread.length > 0 || !view.appNoticeCurrent ? (
            <div className="flex flex-col gap-3">
              <p className="m-0 text-sm">
                Before your first clock-in, read how your location, selfie and clock-ins are used.
              </p>
              {view.appNoticeCurrent ? null : <AppNoticeCard notice={currentAppNotice()} />}
              {unread.map((kind) => (
                <NoticeCard key={kind} kind={kind} />
              ))}
            </div>
          ) : (
            <MyClock
              organisationId={active.organisationId}
              workerId={view.workerId}
              timeZone={timeZone}
              clockedIn={clockedIn}
              withSelfie={clock.selfieConsent}
              sites={clock.sites}
              shiftSiteId={shift?.siteId ?? null}
              lastSiteId={clock.lastPunch?.siteId ?? null}
            />
          )}
          <p className="m-0 text-xs text-fg-muted">
            Online only. Your clock-ins and clock-outs go to your timesheet, which another manager
            approves.
          </p>
          <p className="m-0 text-sm">
            <Link href={`${PATH}/notices`}>Location and selfie notices</Link>
          </p>
        </Card>
      </div>

      <Card title={`Next ${MY_TIME_DAYS_AHEAD} days`} testId="my-time-upcoming">
        {upcoming.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">
            No shifts in the next {MY_TIME_DAYS_AHEAD} days. They show here once a rota with you on
            it is published.
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {upcoming.map((s) => (
              <li
                key={s.id}
                className="flex flex-col gap-0.5 rounded-lg bg-surface p-3 sm:flex-row sm:items-center sm:gap-4"
              >
                <span className="text-sm font-semibold sm:w-28">{formatShortDay(s.date)}</span>
                <span className="text-sm sm:w-32">
                  {formatShiftHours(s.startsAt, s.endsAt, timeZone)}
                </span>
                <span className="min-w-0 text-sm text-fg-muted">
                  {s.postName} at {s.siteName}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <MyTimePage />
      </div>
    </RouteGate>
  );
}
