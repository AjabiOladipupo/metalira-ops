import type { Say } from "@/lib/words";
import { pageSay } from "@/server/identity/company-words";
import { canSeeArea, hasAnyPack, isOwner } from "@/lib/access";
import { isSoleOwnerOption } from "@/lib/sole-owner-link";
import {
  MANAGER_CLOCK_LINK_STARTERS,
  MANAGER_CLOCK_LINK_UNLINKERS,
  linkExpiryDay,
  loadManagerClockLinkState,
  loadSoleOwnerLinkOption,
  type ManagerClockLinkState,
} from "@/server/people/manager-clock-links";
import type { PeoplePageContext } from "@/server/people/page-context";

import { CancelClockLinkForm, StartClockLinkForm, UnlinkClockLinkForm } from "./clock-link-forms";
import { Section } from "./display";
import { SoleOwnerLinkPanel } from "./sole-owner-link-panel";

function describe(state: ManagerClockLinkState, firstName: string, say: Say): string {
  const manager = state.managerName ?? "their manager login";
  switch (state.state) {
    case "linked":
      return `${firstName} clocks in from My time in the manager app, signed in as ${manager}.`;
    case "pending":
      return `Waiting for ${manager} to accept, until ${state.expiresAt ? linkExpiryDay(state.expiresAt) : "the link ends"}.`;
    case "eligible":
      return say`${manager} has a manager login with this {employee}'s email. Link it so they clock in from the manager app.`;
    case "no_match":
      return say("No manager login in your company signs in with this {employee}'s email.");
    case "has_login":
      return say(
        "This {employee} already has a login of their own (the worker app, a phone PIN or an invite).",
      );
    case "manager_linked":
      return say`${manager}'s manager login is already linked to another {employee|adj} record.`;
    case "self":
      return "This is your own record. Another owner, HR or admin links it for you.";
    case "ended":
      return say("This {employee} has left.");
  }
}

/**
 * The employee page's "Manager clock-in" section (slice MC.1): whether a manager login with the
 * record's email may clock in as this employee, for owner, super admin, admin and HR (a role
 * showing People). Start and cancel for those roles; unlink for owner and super admin, never on
 * their own record.
 */
export async function ClockLinkSection({
  ctx,
  workerId,
  firstName,
}: {
  ctx: PeoplePageContext;
  workerId: string;
  firstName: string;
}) {
  const say = await pageSay();
  if (!hasAnyPack(ctx.access, MANAGER_CLOCK_LINK_STARTERS) || !canSeeArea(ctx.access, "people")) {
    return null;
  }
  const state = await loadManagerClockLinkState(ctx.supabase, ctx.organisationId, workerId);
  if (!state) return null;
  const canUnlink = hasAnyPack(ctx.access, MANAGER_CLOCK_LINK_UNLINKERS) && !state.self;
  // Slice MC.3: on their own record, the company's only owner links it themselves.
  const soleOwner =
    state.state === "self" && isOwner(ctx.access)
      ? await loadSoleOwnerLinkOption(ctx.supabase, ctx.organisationId)
      : null;
  const ownPanel =
    soleOwner && isSoleOwnerOption(soleOwner) && soleOwner.workerId === workerId ? soleOwner : null;

  return (
    <Section
      id="manager-clock-in"
      title="Manager clock-in"
      description={say("A manager who is also {an employee} clocks in with their manager login.")}
    >
      <div className="flex flex-col gap-3" data-testid="manager-clock-link">
        <p className="m-0 text-sm" data-state={state.state}>
          {ownPanel
            ? "This is your own record. You are the company's only owner, so you link it yourself."
            : describe(state, firstName, say)}
        </p>
        {ownPanel ? <SoleOwnerLinkPanel option={ownPanel} /> : null}
        {state.state === "eligible" ? (
          <StartClockLinkForm
            workerId={workerId}
            label={`Let ${firstName} clock in with their manager login`}
          />
        ) : null}
        {state.state === "pending" && state.linkId ? (
          <CancelClockLinkForm workerId={workerId} linkId={state.linkId} />
        ) : null}
        {state.state === "linked" && canUnlink ? (
          <>
            <p className="m-0 text-xs text-fg-muted">
              Unlink only on a day they haven&apos;t clocked in or out. Their clock-ins and
              timesheets stay on the record.
            </p>
            <UnlinkClockLinkForm workerId={workerId} />
          </>
        ) : null}
      </div>
    </Section>
  );
}
