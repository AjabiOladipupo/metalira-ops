import { personHref } from "@/lib/person-tabs";
import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import { expiryLabel, windowFrom } from "@/lib/certificates/expiry";
import {
  loadCertificateTypes,
  loadExpiringCertificates,
  loadWaitingCertificates,
} from "@/server/people/certificates-data";
import { peoplePageContext } from "@/server/people/page-context";

import { canOpenPages } from "../../_shell/can-open";
import { RouteGate } from "../../_shell/slots";
import { RemindButton } from "../_components/certificate-row-forms";

export const metadata: Metadata = { title: "Certificates" };

const WINDOWS = [
  { key: "this month", label: "This month" },
  { key: "next month", label: "Next month" },
  { key: "90 days", label: "Next 90 days" },
  { key: "expired", label: "Expired" },
] as const;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * People > Certificates (slice L2.16): who has a certificate or licence expiring, soonest first,
 * with Remind to renew (one fixed message, at most once a week each). Owner, super admin, admin,
 * HR and ops managers.
 */
async function Expiring({
  searchParams,
}: {
  searchParams: PageProps<"/app/people/certificates">["searchParams"];
}) {
  const say = await pageSay();
  const query = await searchParams;
  const ctx = await peoplePageContext();
  const key = WINDOWS.find((w) => w.key === first(query.window))?.key ?? "this month";
  const window = windowFrom(key, ctx.today)!;
  const [types, rows, waiting, canSetUp] = await Promise.all([
    loadCertificateTypes(ctx.supabase, ctx.organisationId),
    loadExpiringCertificates(ctx.supabase, ctx.organisationId, ctx.today, {
      to: window.to,
      expiredOnly: window.expiredOnly,
    }),
    loadWaitingCertificates(ctx.supabase, ctx.organisationId),
    canOpenPages("/app/settings/certificates"),
  ]);
  const expired = rows.filter((r) => r.state === "expired").length;
  const none = window.expiredOnly ? "Nothing has expired" : `Nothing expires ${window.label}`;

  return (
    <>
      <PageHeader
        back={{ href: "/app/people", label: "People" }}
        eyebrow="People"
        title="Certificates"
        description={
          rows.length === 0
            ? `${none}.`
            : `${rows.length} ${window.label}${expired > 0 && !window.expiredOnly ? ` · ${expired} already expired` : ""}`
        }
        actions={
          <Button asChild variant="outline">
            <Link href="/app/settings/certificates">Certificate types</Link>
          </Button>
        }
      />
      <nav aria-label="When" className="flex flex-wrap gap-2">
        {WINDOWS.map((w) => (
          <Button key={w.key} asChild variant={w.key === key ? "default" : "outline"} size="sm">
            <Link
              href={`/app/people/certificates?window=${encodeURIComponent(w.key)}`}
              aria-current={w.key === key ? "page" : undefined}
            >
              {w.label}
            </Link>
          </Button>
        ))}
      </nav>
      {waiting.rows.length > 0 ? (
        <section aria-labelledby="waiting-check" className="flex flex-col gap-2">
          <h2 id="waiting-check" className="m-0 text-base font-semibold">
            {waiting.total} waiting for a check
          </h2>
          <p className="m-0 text-sm text-fg-muted">
            {say(
              "Uploaded by the {workers} themselves. Open each on the person's page to look at it and confirm or reject it; until then, the certificate before stays in use.",
            )}
          </p>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="waiting-certificates">
            {waiting.rows.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 rounded-xl border border-dashed border-line px-4 py-3"
              >
                <Link href={personHref(r.workerId, "certificates")} className="font-semibold">
                  {r.workerName}
                </Link>
                <span className="text-sm text-fg-muted">
                  {r.typeName}
                  {r.staffId ? ` · ${r.staffId}` : ""} · uploaded{" "}
                  {formatDate(r.createdAt.slice(0, 10))}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {types.filter((t) => t.status === "active").length === 0 ? (
        <EmptyState
          illustration={<Illustration name="import-people" size="empty" decorative />}
          message="No certificate types yet. Set them up, then add each person's on their page."
          action={
            canSetUp["/app/settings/certificates"] ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="/app/settings/certificates">Set up certificates</Link>
              </Button>
            ) : undefined
          }
          noAction="Roles that can't open the certificate settings see the sentence only."
        />
      ) : rows.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="all-covered" size="empty" decorative />}
          message={`${none}. Every certificate on file is in date.`}
          noAction="Nothing is expiring, so there is nothing to do."
        />
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="expiring-certificates">
            {rows.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-xl border border-line px-4 py-3"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <Link href={personHref(r.workerId, "certificates")} className="font-semibold">
                    {r.workerName}
                  </Link>
                  <span className="text-sm">
                    {r.typeName}
                    {r.staffId ? <span className="text-fg-muted"> · {r.staffId}</span> : null}
                    {r.sites.length > 0 ? (
                      <span className="text-fg-muted"> · {r.sites.join(", ")}</span>
                    ) : null}
                  </span>
                  <Status tone={r.state === "expired" ? "action" : "partial"}>
                    {expiryLabel(r.expiresOn, r.warnDays, ctx.today)}
                  </Status>
                  {r.lastRemindedAt ? (
                    <span className="text-xs text-fg-muted">
                      Reminded {formatDate(r.lastRemindedAt.slice(0, 10))}
                    </span>
                  ) : null}
                </div>
                <RemindButton certificateIds={[r.id]} />
              </li>
            ))}
          </ul>
          {rows.length > 1 ? (
            <div className="flex justify-end">
              <RemindButton
                certificateIds={rows.slice(0, 30).map((r) => r.id)}
                label={`Remind all ${Math.min(rows.length, 30)}`}
              />
            </div>
          ) : null}
        </>
      )}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/people/certificates">) {
  return (
    <RouteGate href="/app/people/certificates">
      <Expiring searchParams={searchParams} />
    </RouteGate>
  );
}
