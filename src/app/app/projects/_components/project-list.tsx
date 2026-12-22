import Link from "next/link";

import { PhotoFace } from "@/components/profile-photo";
import { Status, StatusDot } from "@/components/status";
import { formatDate } from "@/lib/dates";
import { offTrackReasons, type CompanyProjectTotals } from "@/lib/project-dashboard";
import {
  PROJECT_STATUS_LABELS,
  PROJECT_STATUS_TONES,
  initialsOf,
  progressOf,
  type ProjectTools,
} from "@/lib/projects";
import { cn } from "@/lib/utils";
import type { ProjectView } from "@/server/projects/projects";

const count = (n: number) => n.toLocaleString("en-NG");

const COLUMNS = "lg:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1fr)_4.5rem_minmax(0,1fr)]";

/** The project list (slices 8.0 and PJ.S), under the dashboard since slice 13.13. */
export function ProjectList({
  shown,
  totals,
  tools,
  today,
  billing,
  clientNames,
  personName,
  photos,
}: {
  shown: readonly ProjectView[];
  /** Null when the read failed: the list stays, without progress or dates. */
  totals: CompanyProjectTotals | null;
  tools: ProjectTools;
  today: string;
  billing: boolean;
  clientNames: ReadonlyMap<string, string>;
  personName: ReadonlyMap<string, string>;
  photos: { members: ReadonlyMap<string, string> };
}) {
  return (
    <section
      aria-label={`${count(shown.length)} ${shown.length === 1 ? "project" : "projects"}`}
      className="overflow-hidden rounded-xl border border-line bg-background shadow-[var(--shadow-card)]"
    >
      <div
        className={cn(
          "hidden gap-4 border-b border-line px-4 py-2 type-label text-fg-muted lg:grid",
          COLUMNS,
        )}
        aria-hidden
      >
        <span>Project</span>
        <span>Progress</span>
        <span>Next due</span>
        <span>Manager</span>
        <span>Status</span>
      </div>
      {shown.length === 0 ? (
        <p className="m-0 px-4 py-6 text-sm text-fg-muted">
          No projects match these filters. Clear them to see every project.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0" data-testid="project-list">
          {shown.map((p) => {
            const tasks = totals?.projects.get(p.id)?.tasks;
            const progress = tasks
              ? progressOf(tasks.done, tasks.todo + tasks.in_progress + tasks.blocked + tasks.done)
              : null;
            const nextDue = tasks?.nextDue ?? null;
            const off = offTrackReasons(p, totals?.projects.get(p.id), tools, today);
            const manager = p.managerMembershipId
              ? (personName.get(p.managerMembershipId) ?? "A team member")
              : null;
            const managerPhoto = p.managerMembershipId
              ? photos.members.get(p.managerMembershipId)
              : undefined;
            const client =
              p.projectType === "internal"
                ? "Internal"
                : (clientNames.get(p.clientId ?? "") ?? (billing ? "Client" : "Kept from before"));
            const nextOverdue = nextDue !== null && nextDue < today;
            return (
              <li
                key={p.id}
                className={cn(
                  "flex flex-col gap-1.5 border-b border-line px-4 py-3 last:border-b-0 hover:bg-surface/60 lg:grid lg:items-center lg:gap-4",
                  COLUMNS,
                )}
                data-testid="project-row"
              >
                <div className="flex min-w-0 flex-col">
                  <Link
                    href={`/app/projects/${p.id}`}
                    className="font-semibold break-words text-foreground no-underline hover:text-signal"
                  >
                    {p.name}
                  </Link>
                  <span className="text-sm text-fg-muted">{client}</span>
                </div>
                {/* On a phone the rest is one row under the name; on a computer, columns. */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 lg:contents">
                  <div
                    className="flex min-w-0 items-center gap-2 lg:flex-col lg:items-start lg:gap-1"
                    data-testid="project-progress"
                  >
                    {progress ? (
                      <>
                        <span className="text-sm tabular-nums">{progress.label}</span>
                        <span
                          className="h-1.5 w-12 overflow-hidden rounded-full bg-surface lg:w-full lg:max-w-48"
                          role="img"
                          aria-label={`${progress.percent}% of tasks done`}
                        >
                          <span
                            className="block h-full rounded-full bg-foreground"
                            style={{ width: `${progress.percent}%` }}
                          />
                        </span>
                      </>
                    ) : (
                      <span className="text-sm text-fg-muted">Not read</span>
                    )}
                  </div>
                  <span className="text-sm">
                    {nextDue ? (
                      <span className="inline-flex items-center gap-1.5">
                        {nextOverdue ? (
                          <>
                            <StatusDot tone="action" />
                            <span className="font-semibold">Overdue</span>
                          </>
                        ) : (
                          <span className="text-fg-muted lg:hidden">Due</span>
                        )}
                        {formatDate(nextDue)}
                      </span>
                    ) : (
                      <span className="text-fg-muted">{tasks ? "No dates" : "Not read"}</span>
                    )}
                  </span>
                  {manager ? (
                    <span
                      role="img"
                      className="inline-flex size-8 items-center justify-center rounded-full border border-line bg-surface text-[11px] font-semibold"
                      title={`Manager: ${manager}`}
                      aria-label={`Manager: ${manager}`}
                    >
                      {managerPhoto ? (
                        <PhotoFace src={managerPhoto} size={30} />
                      ) : (
                        initialsOf(manager)
                      )}
                    </span>
                  ) : (
                    <span className="text-sm text-fg-muted">No manager</span>
                  )}
                  <span className="flex flex-wrap gap-x-3">
                    <Status tone={PROJECT_STATUS_TONES[p.status]}>
                      {PROJECT_STATUS_LABELS[p.status]}
                    </Status>
                    {off.pastEnd ? <Status tone="action">Past end date</Status> : null}
                    {off.target ? <Status tone="action">Target off track</Status> : null}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
