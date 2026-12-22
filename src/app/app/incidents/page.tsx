import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { StatusDot } from "@/components/status";
import { Button } from "@/components/ui/button";
import { billingOff, hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { todayIn } from "@/lib/dates";
import {
  INCIDENT_SEVERITIES,
  SEVERITY_LABELS,
  SOURCE_LABELS,
  formatIncidentWhen,
  incidentCount,
  type IncidentSeverity,
  type IncidentStatus,
} from "@/lib/incidents";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { INCIDENT_MANAGERS, incidentTimeZone } from "@/server/workforce/incidents";
import {
  loadIncidentSites,
  loadIncidents,
  loadOpenIncidentCounts,
} from "@/server/workforce/incidents-data";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Incidents" };

const HREF = "/app/incidents";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const FILTER =
  "h-10 max-w-full min-w-0 rounded-lg border border-line bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal";

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

async function IncidentsPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/incidents">["searchParams"];
}) {
  const say = await pageSay();
  const query = await searchParams;
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();

  const statusParam = first(query.status);
  const status: IncidentStatus | "all" =
    statusParam === "closed" || statusParam === "all" ? statusParam : "open";
  const severityParam = first(query.severity);
  const severity = (INCIDENT_SEVERITIES as readonly string[]).includes(severityParam ?? "")
    ? (severityParam as IncidentSeverity)
    : null;
  const siteId = first(query.site) ?? null;
  const from = DAY.test(first(query.from) ?? "") ? first(query.from)! : null;
  const to = DAY.test(first(query.to) ?? "") ? first(query.to)! : null;

  const [timeZone, sites, counts, rows] = await Promise.all([
    incidentTimeZone(supabase, organisationId),
    loadIncidentSites(supabase, organisationId),
    loadOpenIncidentCounts(supabase, organisationId),
    loadIncidents(supabase, organisationId, { status, severity, siteId, from, to }),
  ]);
  const today = todayIn(timeZone);
  const manager = hasAnyPack(access, INCIDENT_MANAGERS);
  const filtered = Boolean(severity || siteId || from || to || status !== "open");

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Incidents"
        description={`${incidentCount(counts.open)} open, ${counts.openHigh.toLocaleString("en-NG")} high severity.`}
        back={{ href: "/app/attendance", label: "Live attendance" }}
        actions={
          <div className="flex flex-wrap gap-2">
            {manager ? (
              <Button asChild variant="outline">
                <Link href={`${HREF}/kinds`}>Kinds</Link>
              </Button>
            ) : null}
            <Button asChild>
              <Link href={`${HREF}/new`}>Log an incident</Link>
            </Button>
          </div>
        }
      />

      {counts.openHigh > 0 ? (
        <p
          role="status"
          className="m-0 flex items-center gap-2 rounded-xl border border-foreground px-4 py-3 text-sm"
          data-testid="incidents-high-banner"
        >
          <StatusDot tone="action" />
          <span>
            <span className="font-semibold">
              {counts.openHigh.toLocaleString("en-NG")} open high-severity
            </span>{" "}
            {counts.openHigh === 1 ? "incident needs" : "incidents need"} a look.{" "}
            <Link href={`${HREF}?status=open&severity=high`}>Show them</Link>
          </span>
        </p>
      ) : null}

      <form
        method="get"
        action={HREF}
        className="flex flex-wrap items-end gap-2"
        data-testid="incident-filters"
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-fg-muted">Status</span>
          <select name="status" defaultValue={status} className={FILTER}>
            <option value="open">Open</option>
            <option value="closed">Closed</option>
            <option value="all">All</option>
          </select>
        </label>
        <label className="flex max-w-full min-w-0 flex-col gap-1 text-sm">
          <span className="text-fg-muted">{say("{Site}")}</span>
          <select name="site" defaultValue={siteId ?? ""} className={FILTER}>
            <option value="">{say("Every {site}")}</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-fg-muted">Severity</span>
          <select name="severity" defaultValue={severity ?? ""} className={FILTER}>
            <option value="">Any</option>
            {INCIDENT_SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {SEVERITY_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-fg-muted">From</span>
          <input type="date" name="from" defaultValue={from ?? ""} max={today} className={FILTER} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-fg-muted">To</span>
          <input type="date" name="to" defaultValue={to ?? ""} max={today} className={FILTER} />
        </label>
        <Button type="submit" variant="outline">
          Show
        </Button>
        {filtered ? (
          <Button asChild variant="ghost">
            <Link href={HREF}>Clear</Link>
          </Button>
        ) : null}
      </form>

      {rows.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="all-covered" size="empty" decorative />}
          message={
            filtered
              ? "No incidents match these filters."
              : "No open incidents. Guards report from the worker app; you can log one here or ask Lira."
          }
          action={
            <Button asChild variant="outline">
              <Link href={`${HREF}/new`}>Log an incident</Link>
            </Button>
          }
          help="incidents"
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="incident-list">
          {rows.map((row) => (
            <li key={row.id}>
              <Link
                href={`${HREF}/${row.id}`}
                className="flex flex-col gap-1 rounded-xl border border-line p-4 text-foreground no-underline hover:bg-surface hover:text-foreground md:flex-row md:items-center md:gap-4"
                data-testid="incident-row"
                data-severity={row.severity}
                data-status={row.status}
              >
                <span className="flex items-center gap-2 text-sm font-semibold md:w-28 md:shrink-0">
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
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-semibold break-words">{row.title}</span>
                  <span className="text-sm text-fg-muted">
                    {[
                      formatIncidentWhen(row.occurredAt, timeZone),
                      row.siteName,
                      row.kindName,
                      row.reporterName ?? SOURCE_LABELS[row.source],
                      row.photoCount > 0
                        ? `${row.photoCount} ${row.photoCount === 1 ? "photo" : "photos"}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <span className="text-sm text-fg-muted md:shrink-0">
                  {row.status === "closed" ? "Closed" : "Open"}
                  {row.clientVisible && !billingOff(access) ? " · Shared with client" : ""}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {rows.length === 200 ? (
        <p className="m-0 text-sm text-fg-muted">
          Showing the latest 200. Narrow the dates to see older ones.
        </p>
      ) : null}
    </div>
  );
}

/**
 * The incident log (slice L2.17): open incidents first by default, filtered by status, site,
 * severity and dates. Read under RLS with the manager's own session: owner, admin and ops
 * manager see every site; a line manager sees their own sites only.
 */
export default function Page({ searchParams }: PageProps<"/app/incidents">) {
  return (
    <RouteGate href={HREF}>
      <IncidentsPage searchParams={searchParams} />
    </RouteGate>
  );
}
