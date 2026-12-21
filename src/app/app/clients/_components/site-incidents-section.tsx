import Link from "next/link";

import { StatusDot } from "@/components/status";
import { billingOff, canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import { SEVERITY_LABELS, formatIncidentWhen } from "@/lib/incidents";
import { getActiveCompany } from "@/server/identity/company-data";
import type { SiteDetail } from "@/server/sites/sites-data";
import { INCIDENT_READERS, incidentTimeZone } from "@/server/workforce/incidents";
import { loadIncidents } from "@/server/workforce/incidents-data";

import { Section } from "../../people/_components/display";
import type { ClientsPageContext } from "./context";

/**
 * Slice L2.17: "Incidents" on a site's (or an office's) page: the latest five there, open or
 * closed, and links to log one and to the full list. Shown while Shifts is on, to roles that read
 * incidents and show Live attendance (RLS still decides which rows: a line manager only at their
 * own sites).
 */
export async function SiteIncidentsSection({
  ctx,
  site,
}: {
  ctx: Pick<ClientsPageContext, "supabase" | "organisationId"> & { access: Access };
  site: Pick<SiteDetail, "id" | "status">;
}) {
  if (!hasAnyPack(ctx.access, INCIDENT_READERS) || !canSeeArea(ctx.access, "attendance")) {
    return null;
  }
  const company = await getActiveCompany();
  if (company?.modules.shifts === false) return null;
  const [rows, timeZone] = await Promise.all([
    loadIncidents(ctx.supabase, ctx.organisationId, { status: "all", siteId: site.id }, 5),
    incidentTimeZone(ctx.supabase, ctx.organisationId),
  ]);
  return (
    <Section
      id="site-incidents"
      title="Incidents"
      description={`Reported in the worker app or logged by managers.${billingOff(ctx.access) ? "" : " Shared with the client only as a summary you write."}`}
    >
      {rows.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">No incidents here yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="site-incidents">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm">
              <span className="flex items-center gap-1.5 font-semibold">
                <StatusDot
                  tone={
                    row.status === "closed"
                      ? "done"
                      : row.severity === "high"
                        ? "action"
                        : "pending"
                  }
                />
                {SEVERITY_LABELS[row.severity]}
              </span>
              <Link href={`/app/incidents/${row.id}`} className="min-w-0 break-words">
                {row.title}
              </Link>
              <span className="text-fg-muted">
                {formatIncidentWhen(row.occurredAt, timeZone)} · {row.kindName}
                {row.status === "closed" ? " · Closed" : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        {site.status === "active" ? (
          <Link href={`/app/incidents/new?site=${site.id}`}>Log an incident here</Link>
        ) : null}
        <Link href={`/app/incidents?status=all&site=${site.id}`}>All incidents at this site</Link>
      </div>
    </Section>
  );
}
