import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { formatDate } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { linkExpiryDay, loadMyManagerClockLinks } from "@/server/people/manager-clock-links";

import { AcceptClockLinkForms } from "../../people/_components/clock-link-forms";
import { RouteGate } from "../../_shell/slots";

export const metadata: Metadata = { title: "Link your login" };

const PATH = "/app/my-time/link";

/**
 * Link your login (slice MC.1): the clock-in links waiting for the signed-in manager, in any of
 * their companies. Accepting links their manager login to their own employee record so they clock
 * in from My time; their role and what they can do stay the same. Declining closes the link.
 */
async function LinkPage() {
  const say = await pageSay();
  const session = await getPageSession();
  if (!session?.active) return null;
  const supabase = await createServerSupabase();
  const links = await loadMyManagerClockLinks(supabase);

  return (
    <>
      <PageHeader
        title="Link your login"
        description={say("Clock in with your manager login, as the {employee} you are.")}
      />
      {links.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="clock-links-empty">
          {say("No links waiting for you. HR starts one from your {employee|adj} record.")}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {links.map((link) => (
            <li
              key={link.id}
              className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4 sm:p-5"
              data-testid="clock-link"
            >
              <div className="flex flex-col gap-1">
                <span className="text-base font-semibold">
                  {link.workerName}
                  {link.staffId ? ` · ${link.staffId}` : ""}
                </span>
                <span className="text-sm text-fg-muted">
                  {link.organisationName}. Asked by {link.requestedByName ?? "your company"} on{" "}
                  {formatDate(link.requestedAt.slice(0, 10))}. Accept by{" "}
                  {linkExpiryDay(link.expiresAt)}.
                </span>
              </div>
              <p className="m-0 text-sm">
                {say(
                  "Accept if this is your own {employee|adj} record. You then see your shifts and clock in and out from My time. Your role and what you can do stay the same, and you never approve your own timesheet or leave.",
                )}
              </p>
              <AcceptClockLinkForms linkId={link.id} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <LinkPage />
      </div>
    </RouteGate>
  );
}
