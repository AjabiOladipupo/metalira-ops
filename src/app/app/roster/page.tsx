import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { StatusDot } from "@/components/status";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { billingOff, canSeeArea } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { addDays, todayIn } from "@/lib/dates";
import {
  formatCoverage,
  formatWeekOf,
  mondayOf,
  parseWeekParam,
  replacementTarget,
  weekEnd,
} from "@/lib/roster";
import { rotationBadgesFor } from "@/lib/roster/rotation";
import { formatPublicationStatus, type PublicationStatus } from "@/lib/roster-publish";
import { createServerSupabase } from "@/lib/supabase/server";
import { MutationError } from "@/server/identity/mutate";
import { loadRosterCertificateNotes } from "@/server/people/certificates-data";
import { workRuleVersions } from "@/server/payroll/work-rules";
import { rotaWarnings } from "@/server/workforce/work-warnings";
import { WorkWarnings } from "@/components/work-warnings";
import { getPageSession } from "@/server/identity/session";
import { loadOwnWorkerIds } from "@/server/people/own-records";
import { canEditRoster } from "@/server/workforce/roster";
import { canEditOfficePosts } from "@/server/sites/office-posts";
import {
  loadRosterCandidates,
  loadRosterSettings,
  loadRosterSites,
  loadRosterWeek,
  trayCards,
} from "@/server/workforce/roster-data";
import { loadPublicationStatus } from "@/server/workforce/roster-publish-data";
import { loadRotationsBetween } from "@/server/workforce/rotations";

import { canOpenPages } from "../_shell/can-open";
import { RouteGate } from "../_shell/slots";
import { RosterBoard } from "./_components/roster-board";
import { rosterEyebrow, siteGroups } from "./_components/site-label";
import { SiteSelect } from "./_components/site-select";

export const metadata: Metadata = { title: "Rota" };

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function rosterHref(siteId: string, week: string): string {
  return `/app/roster?site=${siteId}&week=${week}`;
}

async function RosterPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/roster">["searchParams"];
}) {
  const say = await pageSay();
  const query = await searchParams;
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const settings = await loadRosterSettings(supabase, organisationId);
  const today = todayIn(settings.timeZone);
  const weekStart = parseWeekParam(first(query.week), today);
  const sites = await loadRosterSites(supabase, organisationId);

  if (sites.length === 0) {
    // Slice HO.2: HR and line managers roster offices only.
    // Slice 12.0: so does everyone while the company has Clients and billing off.
    const officeOnly = !canEditRoster(access) || billingOff(access);
    // Slice 13.7: the rota can start before rates are agreed.
    const canStart = (await canOpenPages("/app/roster/start"))["/app/roster/start"];
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title="Rota" description="Who works which post, day by day." />
        <EmptyState
          illustration={<Illustration name="roster-empty" size="empty" decorative />}
          message={
            officeOnly
              ? canEditOfficePosts(access)
                ? say(
                    "No {office} rotas yet. Add a post at {an office}, such as Front desk, and it shows here, ready to fill.",
                  )
                : say(
                    "No {office} rotas for your team yet. HR adds the posts at your team's {office}.",
                  )
              : say(
                  "No posts on the rota yet. Enter {a site}, the shift times and how many people, and its shifts show here, ready to fill.",
                )
          }
          action={
            officeOnly ? (
              canEditOfficePosts(access) ? (
                <Button asChild variant="outline">
                  <Link href="/app/settings/offices">{say("Open {offices}")}</Link>
                </Button>
              ) : null
            ) : (
              <div className="flex flex-wrap justify-center gap-2">
                {canStart ? (
                  <Button asChild className="h-11 px-5">
                    <Link href="/app/roster/start">Start a client&apos;s rota</Link>
                  </Button>
                ) : null}
                <Button asChild variant="outline" className="h-11 px-4">
                  <Link href="/app/clients">Open clients</Link>
                </Button>
              </div>
            )
          }
          noAction={say("HR and line managers who can't add {office} posts are told who does.")}
          help="publish-a-roster"
        />
      </div>
    );
  }

  const requested = first(query.site);
  const site = sites.find((s) => s.id === requested) ?? sites.find((s) => !s.archived) ?? sites[0]!;
  // Slice 12.8d: one's own shifts at a client's site are someone else's to change.
  const ownWorkerIds =
    site.kind === "client" ? await loadOwnWorkerIds(supabase, organisationId, session.user.id) : [];
  const [data, candidates, status] = await Promise.all([
    loadRosterWeek(supabase, organisationId, site.id, weekStart, settings.timeZone),
    loadRosterCandidates(supabase, organisationId, weekStart, site, ownWorkerIds),
    loadPublicationStatus(supabase, organisationId, site.id, weekStart).catch(
      (error: unknown): PublicationStatus | null => {
        if (error instanceof MutationError && error.code !== "unauthenticated") return null;
        throw error;
      },
    ),
  ]);
  const { week } = data;
  // Slice L2.16: a post whose role needs a certificate the worker lacks, or has expired, on the
  // shift day shows a note under their name. It warns, it never blocks (owner answer 11). Only
  // for workers whose certificates the viewer may read; anyone else gets no notes.
  const certificateNotes = await loadRosterCertificateNotes(
    supabase,
    organisationId,
    today,
    week.posts.flatMap((p) =>
      p.cells.flatMap((c) =>
        c.assigned.map((a) => ({ id: a.id, postId: a.postId, workerId: a.workerId, date: a.date })),
      ),
    ),
  ).catch((): Record<string, string> => ({}));
  // Slice L2.19: a badge with the worker's rotation pattern on each assigned day it covers, and
  // "off day" when the rotation has them off that day. Roles that can't read rotations get none.
  const rotationBadges = rotationBadgesFor(
    week.posts.flatMap((p) => p.cells.flatMap((c) => c.assigned)),
    await loadRotationsBetween(supabase, organisationId, weekStart, addDays(weekStart, 6)),
  );
  // Slice 3.5: rest and shift length warnings for the people on this week's rota.
  const weekPeople = week.posts.flatMap((p) => p.cells.flatMap((c) => c.assigned));
  const workNames = new Map(weekPeople.map((a) => [a.workerId, a.workerName]));
  const workChecks = await rotaWarnings(
    supabase,
    organisationId,
    await workRuleVersions(supabase, organisationId),
    [...workNames.keys()],
    weekStart,
    addDays(weekStart, 6),
  );
  // Slice HO.2: every site listed is one the person rosters; the database narrows each change.
  const canEdit = !site.archived;
  const canStartRota = (await canOpenPages("/app/roster/start"))["/app/roster/start"];
  const canPublish = canEdit && weekEnd(weekStart) >= today;
  // Slice L2.19: Roster > Rotations is the roster editors' (owner, admin, ops_manager).
  const canApplyRotations = canEditRoster(access) && canSeeArea(access, "roster");
  const upToDate = status !== null && status.version !== null && status.changed.length === 0;
  const tray = trayCards(week, site.id, candidates, settings, today, say, !billingOff(access));
  const thisWeek = mondayOf(today);
  // Send replacement from the live board (slice 3.7): ?post=&date=&replace=.
  const focusPost = first(query.post);
  const focusDate = first(query.date);
  const focusReplace = first(query.replace);
  // Slice 12.8d: never one's own shift.
  const focusIsOwn = week.posts.some((p) =>
    p.cells.some((c) =>
      c.assigned.some((a) => a.id === focusReplace && ownWorkerIds.includes(a.workerId)),
    ),
  );
  const replacement =
    canEdit &&
    !focusIsOwn &&
    focusPost &&
    UUID.test(focusPost) &&
    focusDate &&
    ISO_DATE.test(focusDate)
      ? replacementTarget(week, {
          postId: focusPost,
          date: focusDate,
          assignmentId: focusReplace && UUID.test(focusReplace) ? focusReplace : null,
        })
      : null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2" data-testid="roster-toolbar">
        <SiteSelect groups={siteGroups(sites, say)} value={site.id} week={weekStart} />
        <nav aria-label="Weeks" className="flex items-center gap-1">
          <Button asChild variant="outline" size="icon">
            <Link href={rosterHref(site.id, addDays(weekStart, -7))} aria-label="Previous week">
              <span aria-hidden>‹</span>
            </Link>
          </Button>
          {weekStart !== thisWeek ? (
            <Button asChild variant="ghost">
              <Link href={rosterHref(site.id, thisWeek)}>This week</Link>
            </Button>
          ) : null}
          <Button asChild variant="outline" size="icon">
            <Link href={rosterHref(site.id, addDays(weekStart, 7))} aria-label="Next week">
              <span aria-hidden>›</span>
            </Link>
          </Button>
        </nav>
        <span className="hidden flex-1 sm:block" />
        {/* Slice 12.0: with Clients gone from the menu, offices and their posts are reached here. */}
        {billingOff(access) && canEditOfficePosts(access) ? (
          <Button asChild variant="outline">
            <Link href="/app/settings/offices">{say("{Offices} and posts")}</Link>
          </Button>
        ) : null}
        {canEdit ? (
          <Button asChild variant="outline">
            <Link href={`/app/roster/copy?site=${site.id}&week=${weekStart}`} prefetch={false}>
              Copy last week
            </Link>
          </Button>
        ) : null}
        {canStartRota ? (
          <Button asChild variant="outline">
            <Link href="/app/roster/start" prefetch={false}>
              Start a client&apos;s rota
            </Link>
          </Button>
        ) : null}
        {canEdit && site.kind === "client" && canApplyRotations ? (
          <Button asChild variant="outline">
            <Link href={`/app/roster/rotations?site=${site.id}`} prefetch={false}>
              Rotations
            </Link>
          </Button>
        ) : null}
        {/* Slice 3.1. */}
        {(await canOpenPages("/app/roster/swaps"))["/app/roster/swaps"] ? (
          <Button asChild variant="outline">
            <Link href="/app/roster/swaps" prefetch={false}>
              Swaps and open shifts
            </Link>
          </Button>
        ) : null}
        {canPublish && !upToDate ? (
          <Button asChild>
            <Link href={`/app/roster/publish?site=${site.id}&week=${weekStart}`} prefetch={false}>
              Publish rota
            </Link>
          </Button>
        ) : (
          <Button
            disabled
            title={upToDate ? "Nothing has changed since it was published" : undefined}
          >
            {upToDate ? "Published" : "Publish rota"}
          </Button>
        )}
      </div>

      <PageHeader
        eyebrow={rosterEyebrow(site, say)}
        title="Rota"
        headline={formatWeekOf(weekStart)}
        description={
          week.posts.length === 0
            ? say("No shifts at this {site} this week.")
            : formatCoverage(week.totals)
        }
      />
      {status ? (
        <p
          className="m-0 -mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"
          data-testid="publication-status"
        >
          <StatusDot tone={status.version === null ? "pending" : upToDate ? "done" : "partial"} />
          <span>{formatPublicationStatus(status, settings.timeZone)}</span>
          {status.version !== null && status.workersAffected > 0 ? (
            <span className="text-fg-muted">
              · Changes for {status.workersAffected}{" "}
              {status.workersAffected === 1 ? say("{worker}") : say("{workers}")} not published yet
            </span>
          ) : null}
        </p>
      ) : null}

      <WorkWarnings
        rows={workChecks.map((w, n) => ({
          key: `${w.workerId}-${w.kind}-${w.date}-${n}`,
          name: workNames.get(w.workerId) ?? "",
          date: w.date,
          text: w.text,
        }))}
      />

      {week.posts.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="roster-empty" size="empty" decorative />}
          message={
            site.kind === "office"
              ? say(
                  "No posts are staffed at this {office} this week. Try another week, or add a post in the {office}'s settings.",
                )
              : say(
                  "No posts are staffed at this {site} this week. Try another week or {site}, or add a post to the contract.",
                )
          }
          noAction={say("The week and {site} pickers above are the way on; the sentence says so.")}
          help="publish-a-roster"
        />
      ) : (
        <RosterBoard
          siteId={site.id}
          weekStart={weekStart}
          today={today}
          timeZone={settings.timeZone}
          weeklyStandardMinutes={settings.weeklyStandardMinutes}
          week={week}
          tray={tray}
          candidates={candidates}
          ownWorkerIds={ownWorkerIds}
          canEdit={canEdit}
          changedCells={status?.version != null ? status.changed : []}
          replacement={replacement}
          onLeave={data.onLeave}
          certificateNotes={certificateNotes}
          rotationBadges={rotationBadges}
        />
      )}
    </div>
  );
}

export default function Page({ searchParams }: PageProps<"/app/roster">) {
  return (
    <RouteGate href="/app/roster">
      <RosterPage searchParams={searchParams} />
    </RouteGate>
  );
}
