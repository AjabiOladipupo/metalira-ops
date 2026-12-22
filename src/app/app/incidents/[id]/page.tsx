import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { StatusDot } from "@/components/status";
import { billingOff, hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import {
  NOTE_KIND_LABELS,
  SEVERITY_LABELS,
  SOURCE_LABELS,
  formatIncidentWhen,
} from "@/lib/incidents";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import {
  INCIDENT_MANAGERS,
  INCIDENT_SHARERS,
  incidentTimeZone,
} from "@/server/workforce/incidents";
import {
  loadIncident,
  loadIncidentKinds,
  type IncidentNoteView,
} from "@/server/workforce/incidents-data";

import { RouteGate } from "../../_shell/slots";
import { NoteForm, PhotoButton } from "../incident-forms";

export const metadata: Metadata = { title: "Incident" };

function noteLine(note: IncidentNoteView): string | null {
  if (note.kind !== "correction") return null;
  const parts: string[] = [];
  if (note.newSeverity)
    parts.push(`Severity to ${SEVERITY_LABELS[note.newSeverity].toLowerCase()}`);
  if (note.newKindName) parts.push(`Kind to ${note.newKindName}`);
  if (note.body) parts.push("Words corrected");
  return parts.length > 0 ? parts.join(" · ") : null;
}

function Section({
  title,
  children,
  testId,
}: {
  title: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-line p-4" data-testid={testId}>
      <h2 className="m-0 type-h3">{title}</h2>
      {children}
    </section>
  );
}

async function IncidentPage({ params }: { params: PageProps<"/app/incidents/[id]">["params"] }) {
  const say = await pageSay();
  const { id } = await params;
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const [incident, timeZone, kinds] = await Promise.all([
    loadIncident(supabase, organisationId, id),
    incidentTimeZone(supabase, organisationId),
    loadIncidentKinds(supabase, organisationId),
  ]);
  if (!incident) notFound();
  const manager = hasAnyPack(access, INCIDENT_MANAGERS);
  const sharer =
    hasAnyPack(access, INCIDENT_SHARERS) && incident.siteKind === "client" && !billingOff(access);
  const when = (at: string) => formatIncidentWhen(at, timeZone);
  const corrected =
    incident.severity !== incident.reportedSeverity ||
    incident.kindName !== incident.reportedKindName;
  const siteHref =
    incident.siteKind === "office"
      ? `/app/settings/offices/${incident.siteId}`
      : incident.clientId
        ? `/app/clients/${incident.clientId}/sites/${incident.siteId}`
        : null;

  return (
    <div
      className="flex flex-col gap-5"
      data-testid="incident-detail"
      data-status={incident.status}
    >
      <PageHeader
        eyebrow={`${SEVERITY_LABELS[incident.severity]} severity · ${incident.kindName}`}
        title={incident.title}
        description={`${when(incident.occurredAt)} at ${incident.siteName}${incident.clientName ? `, ${incident.clientName}` : ""}.`}
        back={{ href: "/app/incidents", label: "Incidents" }}
      />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          <Section title="Report" testId="incident-report-section">
            <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-fg-muted">Status</dt>
              <dd className="m-0 flex items-center gap-2" data-testid="incident-status-value">
                <StatusDot
                  tone={
                    incident.status === "closed"
                      ? "done"
                      : incident.severity === "high"
                        ? "action"
                        : "pending"
                  }
                />
                {incident.status === "closed"
                  ? `Closed${incident.closedAt ? ` ${when(incident.closedAt)}` : ""}`
                  : "Open"}
              </dd>
              <dt className="text-fg-muted">Reported</dt>
              <dd className="m-0">
                {[incident.reporterName, SOURCE_LABELS[incident.source], when(incident.reportedAt)]
                  .filter(Boolean)
                  .join(" · ")}
              </dd>
              {incident.aboutSupervisor ? (
                <>
                  <dt className="text-fg-muted">About</dt>
                  <dd className="m-0" data-testid="incident-about-supervisor">
                    The reporter&apos;s supervisor. Supervisors don&apos;t see this report.
                  </dd>
                </>
              ) : null}
              <dt className="text-fg-muted">{say("{Site}")}</dt>
              <dd className="m-0 break-words">
                {siteHref ? <Link href={siteHref}>{incident.siteName}</Link> : incident.siteName}
              </dd>
              {corrected ? (
                <>
                  <dt className="text-fg-muted">As reported</dt>
                  <dd className="m-0">
                    {SEVERITY_LABELS[incident.reportedSeverity]} · {incident.reportedKindName}
                  </dd>
                </>
              ) : null}
              {billingOff(access) ? null : (
                <>
                  <dt className="text-fg-muted">Client</dt>
                  <dd className="m-0" data-testid="incident-shared">
                    {incident.siteKind === "office"
                      ? say("{An office}: never shared")
                      : incident.clientVisible
                        ? "Shared with a summary"
                        : "Not shared"}
                  </dd>
                </>
              )}
            </dl>
            <p
              className="m-0 text-[15px] break-words whitespace-pre-wrap"
              data-testid="incident-description"
            >
              {incident.description}
            </p>
            {incident.photos.length > 0 ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {incident.photos.map((p) => (
                  <PhotoButton key={p.id} photoId={p.id} position={p.position} />
                ))}
              </div>
            ) : null}
          </Section>

          <Section title="Notes and changes" testId="incident-notes">
            {incident.notes.length === 0 ? (
              <p className="m-0 text-sm text-fg-muted">No notes yet.</p>
            ) : (
              <ol className="m-0 flex list-none flex-col gap-3 p-0">
                {incident.notes.map((note) => (
                  <li
                    key={note.id}
                    className="flex flex-col gap-1 border-l-2 border-line pl-3"
                    data-testid="incident-note"
                    data-kind={note.kind}
                  >
                    <span className="text-xs text-fg-muted">
                      {[NOTE_KIND_LABELS[note.kind], note.authorName, when(note.createdAt)]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    {noteLine(note) ? (
                      <span className="text-sm font-semibold">{noteLine(note)}</span>
                    ) : null}
                    {note.body ? (
                      <p className="m-0 text-sm break-words whitespace-pre-wrap">{note.body}</p>
                    ) : null}
                    {note.reason ? (
                      <p className="m-0 text-sm break-words text-fg-muted">Why: {note.reason}</p>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}
            <NoteForm incidentId={incident.id} kind="note" />
          </Section>
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          {manager ? (
            <Section title={incident.status === "closed" ? "Reopen" : "Close"}>
              <NoteForm
                incidentId={incident.id}
                kind={incident.status === "closed" ? "reopened" : "closed"}
              />
            </Section>
          ) : null}

          {sharer ? (
            <Section title="Share with the client" testId="incident-share">
              {incident.clientVisible && incident.clientSummary ? (
                <p className="m-0 rounded-lg bg-surface px-3 py-2 text-sm break-words whitespace-pre-wrap">
                  {incident.clientSummary}
                </p>
              ) : null}
              <NoteForm
                incidentId={incident.id}
                kind="shared"
                defaultSummary={incident.clientSummary}
              />
              {incident.clientVisible ? (
                <NoteForm incidentId={incident.id} kind="unshared" />
              ) : null}
            </Section>
          ) : null}

          <Section title="Correct">
            <NoteForm
              incidentId={incident.id}
              kind="correction"
              kinds={kinds.filter((k) => k.status === "active")}
              currentSeverity={incident.severity}
              currentKindId={incident.currentKindId}
            />
          </Section>
        </div>
      </div>
    </div>
  );
}

/**
 * One incident (slice L2.17): the report as sent, its photos (60-second links), and every note,
 * correction, close, reopen and share after it, each a new row with who and why. Managers close
 * and reopen; owners and ops managers share a summary with the client.
 */
export default function Page({ params }: PageProps<"/app/incidents/[id]">) {
  return (
    <RouteGate href="/app/incidents/[id]">
      <IncidentPage params={params} />
    </RouteGate>
  );
}
