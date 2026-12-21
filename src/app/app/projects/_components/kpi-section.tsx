import { EmptyState } from "@/components/empty-state";
import { Status } from "@/components/status";
import { formatDate } from "@/lib/dates";
import {
  KPI_DIRECTION_LABELS,
  KPI_STATUS_LABELS,
  KPI_STATUS_TONES,
  MAX_PROJECT_KPIS,
  RISK_KIND_LABELS,
  RISK_STATUS_LABELS,
  RISK_STATUS_TONES,
  describeAmber,
  describeRating,
  describeTarget,
  formatKpiNumber,
  formatKpiValue,
  sortRisks,
  type KpiStatus,
} from "@/lib/project-kpis";
import { cn } from "@/lib/utils";
import { latestReading, type KpiView, type RiskView } from "@/server/projects/kpis";

import { Section, plural } from "../../people/_components/display";
import {
  KpiForm,
  ReadingForm,
  RetireKpiButton,
  RiskForm,
  RiskUpdateForm,
  type Option,
} from "./kpi-forms";

/**
 * A project's KPIs and its risks and issues log (slice 8.3, docs/PHASE_8.md "What 8.3 built").
 * KPI tiles show the reading in force with its status in words (never colour alone); readings are
 * never edited, a wrong one is corrected by a new reading. Risks and issues keep every change as
 * a history entry with its reason. Runners write; Finance reads.
 */

const when = (iso: string | null) => (iso ? formatDate(iso.slice(0, 10)) : "");

function KpiTileView({ kpi }: { kpi: KpiView }) {
  const reading = latestReading(kpi);
  const offTrack = reading?.status === "red";
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-lg p-4",
        offTrack ? "border-[1.5px] border-foreground" : "border border-line",
      )}
      data-testid="kpi-tile"
    >
      <span className="text-[13px] break-words text-fg-muted">{kpi.name}</span>
      <span className="type-kpi break-words">
        {reading ? formatKpiValue(reading.valueMilli, kpi.unit) : "No reading"}
      </span>
      {reading ? (
        <Status tone={KPI_STATUS_TONES[reading.status]} className="text-[13px]">
          {KPI_STATUS_LABELS[reading.status]}
        </Status>
      ) : null}
      <span className="type-caption text-fg-muted">
        {describeTarget(kpi, kpi.unit)}
        {reading ? ` · ${formatDate(reading.measuredOn)}` : ""}
      </span>
    </div>
  );
}

function KpiDetails({
  projectId,
  kpi,
  canWrite,
  today,
}: {
  projectId: string;
  kpi: KpiView;
  canWrite: boolean;
  today: string;
}) {
  const amber = describeAmber(kpi, kpi.unit);
  return (
    <details className="rounded-lg border border-line px-4 py-3" data-testid="kpi-details">
      <summary className="cursor-pointer text-sm font-semibold break-words">
        {kpi.name} · {plural(kpi.readingCount, "reading", "readings")}
      </summary>
      <div className="flex flex-col gap-4 pt-3">
        <p className="m-0 text-sm text-fg-muted">
          {KPI_DIRECTION_LABELS[kpi.direction]}. {describeTarget(kpi, kpi.unit)}
          {amber ? `; ${amber.toLowerCase()}` : "; no amber band"}.
          {kpi.retiredAt ? ` Retired on ${when(kpi.retiredAt)}.` : ""}
        </p>
        {canWrite && !kpi.retiredAt ? (
          <ReadingForm
            projectId={projectId}
            kpiId={kpi.id}
            kpiName={kpi.name}
            unit={kpi.unit}
            today={today}
          />
        ) : null}
        {kpi.readings.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">No readings yet.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="kpi-readings">
            {kpi.readings.map((r) => (
              <li
                key={r.id}
                className="flex min-w-0 flex-col gap-1 rounded-lg border border-line px-3 py-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={cn("font-semibold tabular-nums", r.corrected && "line-through")}>
                    {formatKpiValue(r.valueMilli, kpi.unit)}
                  </span>
                  {r.corrected ? (
                    <Status tone="pending">Corrected</Status>
                  ) : (
                    <Status tone={KPI_STATUS_TONES[r.status]}>{KPI_STATUS_LABELS[r.status]}</Status>
                  )}
                </div>
                <span className="text-sm text-fg-muted">
                  {formatDate(r.measuredOn)} · target {formatKpiNumber(r.targetMilli)} · by{" "}
                  {r.recordedByName}
                  {r.correctsId ? " · a correction" : ""}
                </span>
                {r.note ? (
                  <span className="text-sm break-words whitespace-pre-line">{r.note}</span>
                ) : null}
                {canWrite && !kpi.retiredAt && !r.corrected ? (
                  <details>
                    <summary className="cursor-pointer text-sm font-semibold">Correct it</summary>
                    <div className="pt-2">
                      <ReadingForm
                        projectId={projectId}
                        kpiId={kpi.id}
                        kpiName={kpi.name}
                        unit={kpi.unit}
                        today={today}
                        correctsId={r.id}
                        correctsOn={r.measuredOn}
                      />
                    </div>
                  </details>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {kpi.readingCount > kpi.readings.length ? (
          <p className="m-0 text-sm text-fg-muted">
            The latest {kpi.readings.length.toLocaleString("en-NG")} of{" "}
            {kpi.readingCount.toLocaleString("en-NG")} readings.
          </p>
        ) : null}
        {canWrite && !kpi.retiredAt ? (
          <details>
            <summary className="cursor-pointer text-sm font-semibold">Change the target</summary>
            <div className="flex flex-col gap-3 pt-3">
              <p className="m-0 text-sm text-fg-muted">
                Earlier readings keep the target they were measured against.
              </p>
              <KpiForm
                projectId={projectId}
                kpi={{
                  id: kpi.id,
                  name: kpi.name,
                  unit: kpi.unit,
                  direction: kpi.direction,
                  target: formatKpiNumber(kpi.targetMilli).replace(/,/g, ""),
                  amber:
                    kpi.amberMilli === null
                      ? ""
                      : formatKpiNumber(kpi.amberMilli).replace(/,/g, ""),
                  updatedAt: kpi.updatedAt,
                }}
              />
              <RetireKpiButton projectId={projectId} kpiId={kpi.id} name={kpi.name} />
            </div>
          </details>
        ) : null}
      </div>
    </details>
  );
}

export function ProjectKpiSection({
  projectId,
  kpis,
  canRun,
  cancelled,
  today,
}: {
  projectId: string;
  /** Null when the reader's role doesn't read KPIs. */
  kpis: KpiView[] | null;
  canRun: boolean;
  cancelled: boolean;
  today: string;
}) {
  if (kpis === null) {
    return (
      <Section id="kpis" title="Targets">
        <p className="m-0 text-sm text-fg-muted">KPIs aren&apos;t shown to your role.</p>
      </Section>
    );
  }
  const inUse = kpis.filter((k) => !k.retiredAt);
  const retired = kpis.filter((k) => k.retiredAt);
  const counts: Record<KpiStatus, number> = { green: 0, amber: 0, red: 0 };
  for (const k of inUse) {
    const r = latestReading(k);
    if (r) counts[r.status] += 1;
  }
  const canWrite = canRun && !cancelled;
  return (
    <Section
      id="kpis"
      title="Targets"
      description={
        inUse.length === 0
          ? "What the project is measured on: a number to reach, its unit, and whether higher or lower is better."
          : `${plural(inUse.length, "target", "targets")} in use · ${counts.green.toLocaleString("en-NG")} on track, ${counts.amber.toLocaleString("en-NG")} at risk, ${counts.red.toLocaleString("en-NG")} off track`
      }
    >
      {inUse.length === 0 ? (
        <EmptyState
          message="No targets yet. Add one to track progress."
          noAction="A section of a project page: its add form follows, or the sentence says who adds."
        />
      ) : (
        <div
          className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3"
          data-testid="kpi-tiles"
        >
          {inUse.map((k) => (
            <KpiTileView key={k.id} kpi={k} />
          ))}
        </div>
      )}
      {inUse.length > 0 ? (
        <div className="flex flex-col gap-2">
          {inUse.map((k) => (
            <KpiDetails
              key={k.id}
              projectId={projectId}
              kpi={k}
              canWrite={canWrite}
              today={today}
            />
          ))}
        </div>
      ) : null}
      {canWrite && inUse.length < MAX_PROJECT_KPIS ? (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">Add a target</summary>
          <div className="pt-3">
            <KpiForm projectId={projectId} />
          </div>
        </details>
      ) : null}
      {retired.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">
            Retired targets ({retired.length.toLocaleString("en-NG")})
          </summary>
          <div className="flex flex-col gap-2 pt-3">
            {retired.map((k) => (
              <KpiDetails key={k.id} projectId={projectId} kpi={k} canWrite={false} today={today} />
            ))}
          </div>
        </details>
      ) : null}
    </Section>
  );
}

export function ProjectRiskSection({
  projectId,
  risks,
  canRun,
  cancelled,
  owners,
}: {
  projectId: string;
  /** Null when the reader's role doesn't read the log. */
  risks: RiskView[] | null;
  canRun: boolean;
  cancelled: boolean;
  /** Managers on the project and its manager, by membership. */
  owners: Option[];
}) {
  if (risks === null) {
    return (
      <Section id="risks" title="Risks and problems">
        <p className="m-0 text-sm text-fg-muted">
          Risks and issues aren&apos;t shown to your role.
        </p>
      </Section>
    );
  }
  const rows = sortRisks(
    risks.flatMap((r) => {
      const current = r.updates[0];
      return current
        ? [
            {
              ...r,
              current,
              status: current.status,
              likelihood: current.likelihood,
              impact: current.impact,
              severity: current.severity,
            },
          ]
        : [];
    }),
  );
  const openRisks = rows.filter((r) => r.kind === "risk" && r.status !== "closed").length;
  const openIssues = rows.filter((r) => r.kind === "issue" && r.status !== "closed").length;
  const canWrite = canRun && !cancelled;
  return (
    <Section
      id="risks"
      title="Risks and problems"
      description={
        rows.length === 0
          ? "What could go wrong, what already has, who looks after it and what is being done."
          : `${plural(openRisks, "open risk", "open risks")} · ${plural(openIssues, "open problem", "open problems")}`
      }
    >
      {rows.length === 0 ? (
        <EmptyState
          message="No risks or problems yet."
          noAction="A section of a project page: its add form follows, or the sentence says who adds."
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="project-risks">
          {rows.map((r) => {
            const history = r.updates;
            return (
              <li
                key={r.id}
                className="flex min-w-0 flex-col gap-2 rounded-lg border border-line px-4 py-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <span className="min-w-0 font-medium break-words">{r.title}</span>
                  <span data-testid="risk-status">
                    <Status tone={RISK_STATUS_TONES[r.status]}>
                      {RISK_STATUS_LABELS[r.status]}
                    </Status>
                  </span>
                </div>
                <p className="m-0 text-sm text-fg-muted">
                  {RISK_KIND_LABELS[r.kind]} · {describeRating(r)} · owner{" "}
                  {r.current.ownerName ?? "not set"} · logged {when(r.createdAt)} by{" "}
                  {r.createdByName}
                </p>
                {r.description ? (
                  <p className="m-0 text-sm break-words whitespace-pre-line">{r.description}</p>
                ) : null}
                {r.current.mitigation ? (
                  <div className="flex min-w-0 flex-col gap-0.5 text-sm">
                    <span className="font-medium text-fg-muted">Mitigation</span>
                    <span className="break-words whitespace-pre-line">{r.current.mitigation}</span>
                  </div>
                ) : null}
                {canWrite ? (
                  <details>
                    <summary className="cursor-pointer text-sm font-semibold">Update</summary>
                    <div className="pt-3">
                      <RiskUpdateForm
                        projectId={projectId}
                        owners={owners}
                        risk={{
                          id: r.id,
                          kind: r.kind,
                          title: r.title,
                          seq: r.current.seq,
                          status: r.current.status,
                          likelihood: r.current.likelihood,
                          impact: r.current.impact,
                          severity: r.current.severity,
                          ownerMembershipId: r.current.ownerMembershipId,
                          mitigation: r.current.mitigation,
                        }}
                      />
                    </div>
                  </details>
                ) : null}
                {history.length > 1 ? (
                  <details>
                    <summary className="cursor-pointer text-sm font-semibold">
                      History ({history.length.toLocaleString("en-NG")})
                    </summary>
                    <ol
                      className="m-0 flex list-none flex-col gap-2 p-0 pt-2"
                      data-testid="risk-history"
                    >
                      {history.map((u) => (
                        <li key={u.seq} className="flex min-w-0 flex-col gap-0.5 text-sm">
                          <span className="font-medium">
                            {RISK_STATUS_LABELS[u.status]} ·{" "}
                            {describeRating({ ...u, kind: r.kind })} · owner{" "}
                            {u.ownerName ?? "not set"}
                          </span>
                          <span className="text-fg-muted">
                            {when(u.createdAt)} by {u.createdByName}
                            {u.reason ? `: ${u.reason}` : u.seq === 1 ? ": logged" : ""}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </details>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {canWrite ? (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">Add a risk or problem</summary>
          <div className="pt-3">
            <RiskForm projectId={projectId} owners={owners} />
          </div>
        </details>
      ) : null}
    </Section>
  );
}
