import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { canSeeArea, hasAnyPack, isOwner } from "@/lib/access";
import { WORKER_EXPORTERS } from "@/lib/data-export";
import { formatDate, formatDateTime, lagosToday } from "@/lib/dates";
import { EXPORT_LINK_SECONDS, signedExportLink } from "@/server/data-export/links";
import { loadWorkerDataRequests } from "@/server/data-export/requests";
import { getPageSession } from "@/server/identity/session";
import { hasHrOnlyAnswers } from "@/server/people/own-fields";
import type { PeoplePageContext } from "@/server/people/page-context";

import { Section } from "./display";

/**
 * The person page's "Their data" section (slice 9.2, NDPA): a request they made from the worker
 * app, the copy of their data HR makes and hands to them (a signed link working for 15 minutes),
 * and who made earlier copies and when. HR, owner and super admin, with People shown. Not on one's
 * own record unless an owner (the database refuses it too, MLDX3).
 */
export async function DataRequestSection({
  ctx,
  workerId,
}: {
  ctx: PeoplePageContext;
  workerId: string;
}) {
  if (!hasAnyPack(ctx.access, WORKER_EXPORTERS) || !canSeeArea(ctx.access, "people")) return null;
  const session = await getPageSession();
  if (!session?.active) return null;
  const ownRecord = session.active.linkedWorkerId === workerId && !isOwner(ctx.access);
  const [view, hrOnly] = await Promise.all([
    loadWorkerDataRequests(ctx.supabase, ctx.organisationId, workerId),
    // Slice 2.5: never said about one's own record.
    ownRecord ? false : hasHrOnlyAnswers(ctx.supabase, ctx.organisationId, workerId),
  ]);
  const link = ownRecord
    ? null
    : signedExportLink(
        { kind: "worker", workerId },
        { organisationId: ctx.organisationId, userId: session.user.id },
      );
  return (
    <Section
      id="data-request"
      title="Their data"
      description="A copy of everything the company holds about them, for a request under the data protection law. It holds their personal numbers in full: give it only to them."
    >
      <div className="flex flex-col gap-4" data-testid="data-request-section">
        {view.open ? (
          <p
            role="status"
            className="m-0 rounded-lg border border-foreground bg-surface px-3 py-2.5 text-sm"
            data-testid="data-request-open"
          >
            They asked for a copy on {formatDate(lagosToday(new Date(view.open.requestedAt)))}.
            Making the copy answers it.
          </p>
        ) : null}
        {link ? (
          <div className="flex flex-col gap-3 rounded-xl bg-surface p-4 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-[13px] text-fg-muted">
              The link works for {EXPORT_LINK_SECONDS / 60} minutes, for you only. Making a copy is
              recorded.
            </span>
            <Button asChild>
              <a href={link.href} download data-testid="worker-export-link">
                <Download strokeWidth={1.75} aria-hidden />
                Download their data
              </a>
            </Button>
          </div>
        ) : (
          <p className="m-0 text-sm text-fg-muted" data-testid="worker-export-own">
            This is your own record. Ask another HR person or an owner to make your copy.
          </p>
        )}
        {hrOnly ? (
          <p className="m-0 text-sm" data-testid="data-request-hr-only">
            This copy holds answers from your own fields that are HR only. Read them before you hand
            it over.
          </p>
        ) : null}
        {view.exports.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {view.exports.map((e) => (
              <li key={e.id} className="text-fg-muted">
                Copy made {formatDateTime(e.builtAt)} by {e.builtBy}
                {e.answeredRequest ? ", answering their request" : ""}.
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Section>
  );
}
