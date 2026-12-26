import {
  Banknote,
  CalendarDays,
  ChevronRight,
  CircleHelp,
  ClipboardCheck,
  Clock,
  ListChecks,
  Mail,
  MessageCircle,
  Plane,
  ShieldAlert,
  Users,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { BriefCard } from "@/components/brief/brief-card";
import { UnreadBadge } from "@/components/chat/chat-unread";
import { sumUnread } from "@/lib/chat-view";
import { LogoMark } from "@/components/logo";
import { PhotoFace } from "@/components/profile-photo";
import { ThemeButton } from "@/components/theme/theme-button";
import { APP_HOME_PATH, WORKER_INCIDENT_PATH, WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { myTasksLeft } from "@/lib/checklists";
import { workerMessages } from "@/lib/messages/worker";
import { lettersWaiting } from "@/lib/letters";
import { initials } from "@/lib/people";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadMySurveys } from "@/server/surveys/data";
import { firstChats, workerPageChat } from "@/server/chat/page";
import { signOutWorker } from "@/server/identity/worker-actions";
import { lookupWorkerPageSession } from "@/server/identity/worker-session";
import { loadClockContext, type ClockContext } from "@/server/workforce/clock-data";
import { loadCrewContext } from "@/server/workforce/crew-data";
import { lookupWorkerAttendance, myShiftsToday } from "@/server/workforce/my-attendance";
import { loadCrewTile } from "@/server/workforce/crew-team";
import { greeting } from "@/lib/brief";
import { formatShiftHours, formatShortDay } from "@/lib/roster";
import { markBriefSeenAction } from "@/server/brief/actions";
import { workerPageBrief } from "@/server/brief/page";
import { loadMyPhotoForPage } from "@/server/people/profile-photo-page";
import { getStaffParts } from "@/server/identity/staff-parts";
import { loadMyChecklist } from "@/server/people/checklists-data";
import { loadMyLetters } from "@/server/people/letters-data";
import { loadMyQueries } from "@/server/people/queries";

import { ClockButton } from "../_components/clock/clock-button";
import { InboxLink } from "../_components/inbox-link";
import { InstallCard } from "../_components/offline/install-card";
import { WorkerSignOutForm } from "../_components/offline/sign-out-form";
import { SupervisorLiraEntry } from "../_components/lira/supervisor-lira-entry";
import { ShiftTodayCard } from "../_components/shift-today-card";

export const metadata: Metadata = { title: "Home" };

const TILES = [
  { href: "/m/shifts", label: workerMessages.home.tiles.shifts, Icon: CalendarDays },
  // Slice 4.3: the worker's days this pay period, with "This is wrong".
  { href: "/m/hours", label: "My hours", Icon: Clock },
  { href: "/m/leave", label: workerMessages.home.tiles.leave, Icon: Plane },
  { href: "/m/payslips", label: workerMessages.home.tiles.payslips, Icon: Banknote },
  // Slice L2.17: report an incident at a site (works offline, like a checkpoint scan).
  { href: WORKER_INCIDENT_PATH, label: workerMessages.home.tiles.incident, Icon: ShieldAlert },
  { href: "/m/help", label: workerMessages.home.tiles.help, Icon: CircleHelp },
] as const;

/** "Hello, Musa" and the avatar that opens Me, or the explanation for an unlinked login. */
async function Header() {
  const lookup = await lookupWorkerPageSession();
  if (lookup.type === "signed_out") redirect(WORKER_SIGN_IN_PATH);
  if (lookup.type === "not_worker") redirect(APP_HOME_PATH);
  if (lookup.type === "unlinked") {
    return (
      <div className="flex flex-col gap-4">
        <div className="-mb-2 flex justify-end">
          <ThemeButton className="-mr-2" />
        </div>
        <div className="flex flex-col gap-1.5">
          <h1 className="m-0 font-display text-[25px] leading-tight font-bold">
            {workerMessages.home.unlinkedTitle}
          </h1>
          <p className="m-0 text-[15px] text-fg-muted">{workerMessages.home.unlinked}</p>
        </div>
        <WorkerSignOutForm
          action={signOutWorker}
          label={workerMessages.home.signOut}
          variant="outline"
          buttonClassName="h-11 rounded-lg"
        />
      </div>
    );
  }
  const worker = lookup.session;
  const photo = (await loadMyPhotoForPage(worker.organisationId)).url;
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="flex min-w-0 items-center gap-2">
        <LogoMark size={24} />
        <h1 className="m-0 truncate font-display text-xl font-bold">
          {workerMessages.home.hello(worker.firstName)}
        </h1>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        <InboxLink />
        <ThemeButton />
        <Link
          href="/m/me"
          aria-label={workerMessages.home.myProfile}
          className="flex size-11 shrink-0 items-center justify-center rounded-full bg-foreground text-sm font-semibold text-background no-underline hover:text-background"
        >
          {photo ? <PhotoFace src={photo} size={44} /> : initials(worker)}
        </Link>
      </span>
    </div>
  );
}

/**
 * Today's shift card and the shortcut tiles. When the company has Shifts switched off (slice
 * 3.0) there is no shift card and no My shifts tile.
 */
async function HomeBody() {
  const lookup = await lookupWorkerPageSession();
  const shifts = lookup.type !== "worker" || lookup.session.shiftsEnabled;
  // Slice 12.9: someone who doesn't clock in has no clock or shifts, and My hours only while recent
  // days are there to check. A crew supervisor still clocks their crew in.
  const attendance = await lookupWorkerAttendance();
  const tiles = shifts
    ? TILES.filter(
        (t) =>
          (t.href !== "/m/shifts" || attendance.clock) &&
          (t.href !== "/m/hours" || attendance.hours),
      )
    : TILES.filter(
        (t) => t.href !== "/m/shifts" && t.href !== "/m/hours" && t.href !== WORKER_INCIDENT_PATH,
      );
  const now = new Date();
  const supabase = shifts && lookup.type === "worker" ? await createServerSupabase() : null;
  const clock =
    supabase && lookup.type === "worker"
      ? await loadClockContext(supabase, lookup.session.organisationId, now)
      : null;
  // Worker-supervisors (the line manager of a crew) get the crew clock-in card (slice 3.6).
  const crewSize =
    supabase && lookup.type === "worker" && clock && !clock.left
      ? await loadCrewContext(supabase, lookup.session.organisationId)
          .then((c) => c.crewSize)
          .catch(() => 0)
      : 0;
  // Worker-supervisors get the Approvals row (slice 4.7b, SupHome board): their crew's days and
  // leave at step 1, on /m/team. Shown only when they supervise someone.
  const approvals =
    lookup.type === "worker"
      ? await loadCrewTile(
          supabase ?? (await createServerSupabase()),
          lookup.session.organisationId,
        ).catch(() => null)
      : null;
  return (
    <>
      {shifts && attendance.clock ? (
        <Suspense
          fallback={<span aria-hidden className="block h-[118px] rounded-xl border border-line" />}
        >
          <ShiftTodayCard />
        </Suspense>
      ) : null}
      {clock && !clock.left && attendance.clock ? (
        <ClockButton lastPunch={clockLastPunch(clock)} />
      ) : null}
      {crewSize > 0 ? (
        <Link
          href="/m/crew"
          data-testid="crew-card"
          className="fx-press fx-raise flex h-16 items-center gap-3 rounded-xl bg-foreground px-4 text-background no-underline hover:text-background hover:opacity-90"
        >
          <Users strokeWidth={1.75} className="size-6 shrink-0" aria-hidden />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-display text-lg font-bold">{workerMessages.crew.homeCard}</span>
            <span className="text-[13px] opacity-80">
              {workerMessages.crew.homeCardLine(crewSize)}
            </span>
          </span>
          <ChevronRight strokeWidth={1.75} className="size-5 shrink-0" aria-hidden />
        </Link>
      ) : null}

      {/* Slice L2.21: the supervisor's Ask Lira row, above Approvals. */}
      {approvals ? <SupervisorLiraEntry variant="row" /> : null}

      {approvals ? (
        <Link
          href="/m/team"
          data-testid="approvals-row"
          className="flex min-h-14 items-center gap-3.5 rounded-xl border border-line px-4 text-base font-medium text-foreground no-underline hover:bg-surface hover:text-foreground"
        >
          <ClipboardCheck strokeWidth={1.75} className="size-[22px] shrink-0" aria-hidden />
          <span className="flex-1">Approvals</span>
          <span
            className="inline-flex items-center gap-1.5 font-semibold tabular-nums"
            data-testid="approvals-count"
          >
            <span
              aria-hidden
              className={`inline-block size-2 rounded-full border-[1.5px] border-foreground ${approvals.count > 0 ? "bg-foreground" : ""}`}
            />
            {approvals.count}
            <span className="sr-only"> to approve</span>
          </span>
          <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
        </Link>
      ) : null}

      <Suspense fallback={null}>
        <LettersRow />
      </Suspense>

      <Suspense fallback={null}>
        <SurveyRow />
      </Suspense>

      <Suspense fallback={null}>
        <ChecklistRow />
      </Suspense>

      <Suspense fallback={null}>
        <ChatRow />
      </Suspense>

      <nav aria-label={workerMessages.home.shortcuts} className="grid grid-cols-2 gap-3 pt-2">
        {tiles.map(({ href, label, Icon }) => (
          <Link
            key={href}
            href={href}
            className="fx-press fx-raise flex h-[104px] flex-col justify-between rounded-xl bg-surface p-4 text-[17px] font-semibold text-foreground no-underline hover:bg-line hover:text-foreground"
          >
            <span className="flex items-start justify-between">
              <Icon strokeWidth={1.75} className="size-[26px]" aria-hidden />
              <ChevronRight strokeWidth={1.75} className="size-4 text-fg-muted" aria-hidden />
            </span>
            {label}
          </Link>
        ))}
      </nav>
    </>
  );
}

/**
 * "Your brief is ready" (slice ML.1), with today's shift, which the card below reads for the same
 * request anyway. Its own boundary: nothing on this screen waits for it.
 */
async function MorningBrief() {
  const mine = await workerPageBrief();
  if (mine?.state.state !== "on" || !mine.state.ready || mine.state.stopped || mine.state.seen) {
    return null;
  }
  const { today } = mine.state;
  const attendance = await lookupWorkerAttendance();
  const shifts = attendance.clock ? await myShiftsToday().catch(() => null) : null;
  const shift = shifts?.shifts.find((s) => s.date === today);
  return (
    <BriefCard
      day={{ userId: mine.userId, organisationId: mine.organisationId, on: today }}
      greeting={greeting(mine.name, mine.state.morning)}
      text={
        shift && shifts
          ? `You work ${formatShiftHours(shift.startsAt, shift.endsAt, shifts.timeZone)} at ${shift.siteName} today. Your brief has the rest.`
          : "Your brief for today is ready."
      }
      href="/m/brief"
      onSeen={markBriefSeenAction}
    />
  );
}

/** "1 letter to sign" (slice 2.2a), while one waits for this person's answer. */
async function LettersRow() {
  const lookup = await lookupWorkerPageSession();
  if (lookup.type !== "worker") return null;
  const { organisationId } = lookup.session;
  if (!(await getStaffParts(organisationId)).letters) return null;
  const letters = await loadMyLetters(await createServerSupabase(), organisationId).catch(
    () => null,
  );
  const words = lettersWaiting(letters ?? []);
  if (!words) return null;
  return (
    <Link
      href={words.href}
      data-testid="letters-row"
      className="flex min-h-14 items-center gap-3.5 rounded-xl border border-foreground px-4 text-base font-medium text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <Mail strokeWidth={1.75} className="size-[22px] shrink-0" aria-hidden />
      <span className="flex-1">{words.text}</span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** "1 survey to answer" (slice 5.5). Worked out on opening: no notice is stored for a survey. */
async function SurveyRow() {
  const lookup = await lookupWorkerPageSession();
  if (lookup.type !== "worker") return null;
  const { organisationId } = lookup.session;
  if (!(await getStaffParts(organisationId)).surveys) return null;
  const surveys = await loadMySurveys(await createServerSupabase(), organisationId).catch(
    () => null,
  );
  const left = (surveys ?? []).filter((s) => !s.answered).length;
  if (left === 0) return null;
  return (
    <Link
      href="/m/me/surveys"
      data-testid="survey-row"
      className="flex min-h-14 items-center gap-3.5 rounded-xl border border-foreground px-4 text-base font-medium text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <ListChecks strokeWidth={1.75} className="size-[22px] shrink-0" aria-hidden />
      <span className="flex-1">
        {left} {left === 1 ? "survey" : "surveys"} to answer
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** "2 things to do before you start" (slice 2.3), until they are done. */
async function ChecklistRow() {
  const lookup = await lookupWorkerPageSession();
  if (lookup.type !== "worker") return null;
  const { organisationId } = lookup.session;
  if (!(await getStaffParts(organisationId)).checklists) return null;
  const tasks = await loadMyChecklist(await createServerSupabase(), organisationId).catch(
    () => null,
  );
  const left = myTasksLeft(tasks ?? []);
  if (left === 0) return null;
  return (
    <Link
      href="/m/checklist"
      data-testid="checklist-row"
      className="flex min-h-14 items-center gap-3.5 rounded-xl border border-foreground px-4 text-base font-medium text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <ListChecks strokeWidth={1.75} className="size-[22px] shrink-0" aria-hidden />
      <span className="flex-1">
        {left} {left === 1 ? "thing" : "things"} to do as you join
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/** Team chat and its unread messages (slice 14.1), while it is on for this worker. */
async function ChatRow() {
  const chat = await workerPageChat();
  if (!chat?.state.canRead) return null;
  const unread = sumUnread((await firstChats(chat)) ?? []);
  return (
    <Link
      href="/m/chat"
      data-testid="chat-home-row"
      className="flex min-h-14 items-center gap-3.5 rounded-xl border border-line px-4 text-base font-medium text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <MessageCircle strokeWidth={1.75} className="size-[22px] shrink-0" aria-hidden />
      <span className="flex-1">Chat</span>
      <UnreadBadge count={unread} />
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}

/**
 * "1 query from Kola Adebayo · reply by Mon 2 Nov" (WkHome board, slice 4.6): queries still
 * awaiting the worker's reply, the earliest reply-by date first. Nothing when there are none.
 */
async function QueryBanner() {
  const lookup = await lookupWorkerPageSession();
  if (lookup.type !== "worker") return null;
  const queries = await loadMyQueries({
    supabase: await createServerSupabase(),
    organisationId: lookup.session.organisationId,
    workerId: lookup.session.workerId,
  }).catch(() => []);
  const waiting = queries
    .filter((q) => q.status === "awaiting_reply")
    .sort((a, b) => a.replyBy.localeCompare(b.replyBy));
  const first = waiting[0];
  if (!first) return null;
  return (
    <Link
      href="/m/queries"
      data-testid="home-query-banner"
      className="flex items-center justify-between gap-2 rounded-xl border-[1.5px] border-foreground px-3.5 py-3 text-[15px] font-semibold text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      {workerMessages.queries.homeBanner(
        waiting.length,
        first.raisedByName,
        formatShortDay(first.replyBy),
      )}
      <ChevronRight strokeWidth={1.75} className="size-[18px] shrink-0" aria-hidden />
    </Link>
  );
}

/** The server's last punch for the round Clock in / Clock out button (slice 3.5). */
function clockLastPunch(clock: ClockContext) {
  return clock.lastPunch
    ? {
        kind: clock.lastPunch.kind,
        recordedAt: clock.lastPunch.recordedAt,
        open: clock.lastPunch.open,
      }
    : null;
}

function HomeBodySkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-3">
      <span className="h-[106px] rounded-xl bg-surface" />
      <div className="grid grid-cols-2 gap-3 pt-2">
        {TILES.map((t) => (
          <span key={t.href} className="h-[104px] rounded-xl bg-surface" />
        ))}
      </div>
    </div>
  );
}

/**
 * Worker home, from the WkHome board (slice 1.10): greeting, today's published shift (slice 3.3),
 * shortcut tiles, and the location line. The board's language picker is
 * hidden: English only for now (owner decision 16).
 */
export default function WorkerHomePage() {
  const copy = workerMessages.home;
  return (
    <main className="flex flex-1 flex-col gap-3 px-4 pt-4 pb-4">
      <Suspense
        fallback={
          <div aria-hidden className="flex h-11 items-center justify-between">
            <span className="h-6 w-40 rounded bg-surface" />
            <span className="size-11 rounded-full bg-surface" />
          </div>
        }
      >
        <Header />
      </Suspense>

      <Suspense fallback={null}>
        <QueryBanner />
      </Suspense>

      <Suspense fallback={null}>
        <MorningBrief />
      </Suspense>

      <Suspense fallback={<HomeBodySkeleton />}>
        <HomeBody />
      </Suspense>

      <InstallCard />

      <p className="m-0 mt-auto pt-4 text-center text-[13px] text-fg-muted">{copy.location}</p>
    </main>
  );
}
