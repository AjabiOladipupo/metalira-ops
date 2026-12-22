import { canSeeArea, hasAnyPack } from "@/lib/access";
import {
  ATTENDANCE_LABELS,
  attendanceAhead,
  attendanceEnd,
  attendanceOn,
  attendanceSourceText,
} from "@/lib/attendance-groups";
import { addDays, formatDate } from "@/lib/dates";
import { getActiveCompany } from "@/server/identity/company-data";
import { pageSay } from "@/server/identity/company-words";
import {
  ATTENDANCE_READERS,
  ATTENDANCE_WRITERS,
  loadAttendanceVersions,
  loadPersonAttendance,
} from "@/server/people/attendance";
import type { PeoplePageContext } from "@/server/people/page-context";

import { AttendanceForm } from "../../settings/attendance/attendance-form";
import { Section } from "./display";

/**
 * The person page's "Clocking in" section (slice 12.9): whether this person clocks in, which
 * setting says so and what changes later. The owner and HR set it for one person here, never for
 * themselves; groups are on Settings > Who clocks in.
 */
export async function AttendanceSection({
  ctx,
  workerId,
  name,
  own,
  workerActive,
}: {
  ctx: PeoplePageContext;
  workerId: string;
  name: string;
  /** The viewer's own employee record. */
  own: boolean;
  workerActive: boolean;
}) {
  if (!hasAnyPack(ctx.access, ATTENDANCE_READERS) || !canSeeArea(ctx.access, "people")) return null;
  const company = await getActiveCompany();
  if (company && !company.modules.shifts) return null;
  const [say, answers, versions] = await Promise.all([
    pageSay(),
    loadPersonAttendance(ctx.supabase, ctx.organisationId, workerId),
    loadAttendanceVersions(ctx.supabase, ctx.organisationId, { workerId }),
  ]);
  const now = answers[0];
  if (!now) return null;
  const canEdit = hasAnyPack(ctx.access, ATTENDANCE_WRITERS) && workerActive;
  const current = attendanceOn(versions, ctx.today);
  const ownSetting =
    (current !== null && current.attendance !== "follow") ||
    attendanceAhead(versions, ctx.today).length > 0;
  return (
    <Section
      id="attendance"
      title={now.off ? "Doesn't clock in" : "Clocks in"}
      description={
        now.off
          ? "No clocking in, shifts or hours. The monthly salary is paid in full."
          : "Shifts, clocking in and timesheets as usual."
      }
    >
      <div className="flex flex-col gap-1 text-sm" data-testid="attendance-state">
        <p className="m-0">Because of: {attendanceSourceText(now.source, now.sourceName, say)}.</p>
        {answers.slice(1).map((a) => (
          <p key={a.from} className="m-0">
            From {formatDate(a.from)}: {a.off ? "doesn't clock in" : "clocks in"} (
            {attendanceSourceText(a.source, a.sourceName, say)}).
          </p>
        ))}
      </div>
      {versions.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-fg-muted">
            Own setting: history · {versions.length}
          </summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0 text-[13px] text-fg-muted">
            {versions.map((v) => {
              const end = attendanceEnd(versions, v, addDays);
              return (
                <li key={v.id}>
                  {ATTENDANCE_LABELS[v.attendance]} from {formatDate(v.effectiveFrom)}
                  {end.never ? " (replaced)" : end.to ? ` to ${formatDate(end.to)}` : ""}.{" "}
                  {v.byName ?? "A manager"}, {formatDate(v.createdAt.slice(0, 10))}
                  {v.keepsOwn ? ", to stay as they were when they set a group" : ""}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
      {!canEdit ? null : own ? (
        <p className="m-0 text-sm text-fg-muted">
          Someone else changes this for you: nobody switches their own clocking in.
        </p>
      ) : (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Change for this person</summary>
          <div className="mt-3">
            <AttendanceForm
              key={versions[0]?.id ?? "none"}
              scope="worker"
              target={workerId}
              name={name}
              today={ctx.today}
              lastDay={addDays(ctx.today, 365)}
              initial={now.off ? "off" : "on"}
              canFollow={ownSetting}
            />
          </div>
        </details>
      )}
    </Section>
  );
}
