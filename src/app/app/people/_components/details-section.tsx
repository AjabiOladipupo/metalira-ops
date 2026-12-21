import Link from "next/link";

import { canAccessHref } from "@/lib/nav";
import {
  bankStepPeople,
  missingSections,
  sectionsPhrase,
  DETAIL_SECTION_LABELS,
} from "@/lib/worker-details";
import {
  loadBankStepMembers,
  loadDetailsOnFile,
  loadOpenDetailLink,
} from "@/server/people/detail-links";
import { lagosDate } from "@/lib/worker-invites";
import type { PeoplePageContext } from "@/server/people/page-context";

import { AskDetailsForm, CancelLinkForm } from "./details-forms";
import { Section } from "./display";

/**
 * The employee page's "Ask for their details" section (slice 11.11), for the owner, a super admin
 * and HR. The sections still missing start ticked, so "Ask for missing details" is one press. A
 * link already out is shown with its state; details waiting for review open the review. Never
 * shown for someone who has left, or on one's own record (the database refuses both).
 */
export async function DetailsSection({
  ctx,
  workerId,
  hasEmail,
  active,
  self,
  justAdded,
}: {
  ctx: PeoplePageContext;
  workerId: string;
  hasEmail: boolean;
  active: boolean;
  self: boolean;
  /** Came straight from "Add employee": say what to do next. */
  justAdded?: boolean;
}) {
  if (!active || self || !canAccessHref(ctx.access, "/app/people/details")) return null;
  const [onFile, open, members] = await Promise.all([
    loadDetailsOnFile(ctx.supabase, ctx.organisationId, workerId),
    loadOpenDetailLink(ctx.supabase, ctx.organisationId, workerId),
    loadBankStepMembers(ctx.supabase, ctx.organisationId),
  ]);
  if (!onFile) return null;
  // Review L1: a failed read shows no warning; the database still refuses.
  const bankStepOk = members ? bankStepPeople(ctx.userId, workerId, members).enough : null;
  const missing = missingSections(onFile);
  const waitingForReview = open?.status === "submitted";
  const linkOut = open?.status === "sent";
  return (
    <Section
      id="ask-details"
      title="Ask for their details"
      description={
        justAdded
          ? "Added. Ask them for the rest instead of typing it yourself: they fill it in on their phone and you check it."
          : "They fill in their own details on their phone; you check what they send before it is used. Bank details also need a second person to approve them."
      }
    >
      {waitingForReview && open ? (
        <p className="m-0 text-sm" data-testid="details-waiting">
          They sent {sectionsPhrase(open.sections)}.{" "}
          <Link href={`/app/people/details/${open.id}`} className="font-medium">
            Review what they sent
          </Link>
        </p>
      ) : (
        <>
          {linkOut && open ? (
            <div className="flex flex-col gap-2" data-testid="details-link-out">
              <p className="m-0 text-sm">
                A link for {sectionsPhrase(open.sections)} is out. It works once, until{" "}
                {lagosDate(open.expiresAt)}. Waiting for them.
              </p>
              <CancelLinkForm linkId={open.id} workerId={workerId} />
            </div>
          ) : null}
          {missing.length === 0 ? (
            <p className="m-0 text-sm text-fg-muted">
              Everything the form asks for is on file. You can still ask again, for example to
              replace a bank account.
            </p>
          ) : (
            <p className="m-0 text-sm text-fg-muted">
              Missing: {missing.map((s) => DETAIL_SECTION_LABELS[s].toLowerCase()).join(", ")}.
            </p>
          )}
          <AskDetailsForm
            workerId={workerId}
            hasEmail={hasEmail}
            ticked={missing}
            asking={linkOut}
            bankStepOk={bankStepOk}
            idPrefix={`ask-${workerId}`}
          />
        </>
      )}
    </Section>
  );
}
