import Link from "next/link";

import { hasAnyPack, type Access } from "@/lib/access";
import { addDays } from "@/lib/dates";
import { formatRoundsRule, formatVersionDates } from "@/lib/patrols/rounds";
import { getActiveCompany } from "@/server/identity/company-data";
import type { SiteDetail } from "@/server/sites/sites-data";
import {
  currentAndNext,
  loadPatrolSchedules,
  PATROL_SCHEDULE_WRITERS,
} from "@/server/workforce/patrol-schedules";

import { Section } from "../../people/_components/display";
import type { ClientsPageContext } from "./context";
import { PatrolRoundsForm, StopPatrolRoundsForm } from "./patrol-round-forms";

/**
 * Slice L2.11: "Patrol rounds" on a site's (or an office's) page. Shows the rounds in force and
 * any planned change, in words; owners, super admins, admins and operations managers set new
 * rounds from a day or stop them. Shown only while Shifts is on and the site has checkpoints.
 * Patrols (/app/attendance/patrols) then marks each round done, part done or missed.
 */
export async function PatrolRoundsSection({
  ctx,
  site,
}: {
  ctx: Pick<ClientsPageContext, "supabase" | "organisationId" | "today"> & { access: Access };
  site: SiteDetail;
}) {
  const company = await getActiveCompany();
  if (company?.modules.shifts === false) return null;
  if (site.checkpoints.length === 0 && site.status !== "active") return null;
  const versions = await loadPatrolSchedules(ctx.supabase, ctx.organisationId, site.id);
  const { current, next } = currentAndNext(versions, ctx.today);
  const canEdit =
    hasAnyPack(ctx.access, PATROL_SCHEDULE_WRITERS) &&
    site.status === "active" &&
    site.checkpoints.length > 0;
  const latest = next ?? current;

  return (
    <Section
      id="patrol-rounds"
      title="Patrol rounds"
      description="When rounds are expected here. Patrols marks each round done, part done or missed against the checkpoint scans."
    >
      {site.checkpoints.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">Add checkpoints before setting rounds.</p>
      ) : null}
      {current || next ? (
        <dl className="m-0 flex flex-col gap-3 text-[15px]" data-testid="patrol-rounds-now">
          {current ? (
            <div className="flex flex-col gap-0.5">
              <dt className="text-[13px] font-medium text-fg-muted">
                Now · {formatVersionDates(current)}
              </dt>
              <dd className="m-0">{formatRoundsRule(current)}</dd>
            </div>
          ) : null}
          {next ? (
            <div className="flex flex-col gap-0.5">
              <dt className="text-[13px] font-medium text-fg-muted">
                Planned · {formatVersionDates(next)}
              </dt>
              <dd className="m-0">{formatRoundsRule(next)}</dd>
            </div>
          ) : null}
        </dl>
      ) : site.checkpoints.length > 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          No rounds set. Patrols shows scans only, never a missed round.
        </p>
      ) : null}
      {canEdit ? (
        <PatrolRoundsForm
          siteId={site.id}
          today={ctx.today}
          tomorrow={addDays(ctx.today, 1)}
          checkpoints={site.checkpoints.map((c) => ({ id: c.id, name: c.name }))}
          initial={
            latest
              ? {
                  days: latest.daysOfWeek,
                  startTime: latest.startTime,
                  endTime: latest.endTime,
                  everyMinutes: latest.everyMinutes,
                  graceMinutes: latest.graceMinutes,
                  checkpointIds: latest.checkpointIds,
                }
              : null
          }
        />
      ) : null}
      {canEdit && (current || next) ? (
        <StopPatrolRoundsForm siteId={site.id} today={ctx.today} />
      ) : null}
      {current || next ? (
        <Link
          href={`/app/attendance/patrols?site=${site.id}&day=${addDays(ctx.today, -1)}`}
          className="text-sm"
        >
          See last night&apos;s rounds
        </Link>
      ) : null}
    </Section>
  );
}
