import { loadPeoplePhotos } from "@/server/people/profile-photos";
import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { actsAsOwner, isOwner as isOwnerKind } from "@/lib/access";
import { needsSecondOwner, ownerChangeChoices } from "@/lib/owners";
import { ROLE_LABELS } from "@/lib/roles";
import {
  CUSTOM_ROLE_CAP,
  canManageInvite,
  customRolePackList,
  customRoleValue,
  inviteState,
  isTeamRole,
  roleOptions,
} from "@/lib/team";
import { requireAppAccess } from "@/server/identity/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadPendingOwnerChanges } from "@/server/identity/owners";
import {
  approvalsLeftWithoutApprover,
  decidesLeave,
  ownersLeftForLeave,
  ownersLeftWithout,
} from "@/lib/area-approvers";
import { loadAreaApprovalInputs } from "@/server/identity/area-members";
import { loadCustomRoles } from "@/server/identity/custom-roles";
import { loadTeam } from "@/server/identity/team";
import { plural } from "@/lib/worker-invites";

import { RouteGate } from "../../_shell/slots";
import {
  MakeOwnerForm,
  OtherOwnerForms,
  PendingOwnerChanges,
  StepDownForm,
  type OwnerChangeView,
} from "./owner-forms";
import { CreateCustomRoleForm, CustomRoleRowView } from "./custom-role-forms";
import { ConfirmPayrollForm, InviteForm, InviteRow, MemberRow, type Option } from "./team-forms";

import { TwoStepTeam } from "./two-step-section";
import { loadBranchLimits } from "@/server/identity/branch-limit";
import { BranchLimitForm } from "./branch-limits";

export const metadata: Metadata = { title: "Team" };

const HREF = "/app/settings/team";

/** Managers, pending invites, owner changes and the invite form. Owners and admins. */
async function TeamSettings() {
  const say = await pageSay();
  const session = await requireAppAccess(HREF);
  const { organisationId, role, access } = session.active;
  const supabase = await createServerSupabase();
  // Custom roles (CR.3): owners and super admins manage and give them.
  const managesRoles = actsAsOwner(access);
  const [team, pendingOwners, customRoles, approvals] = await Promise.all([
    loadTeam(supabase, organisationId),
    loadPendingOwnerChanges(supabase, organisationId),
    managesRoles ? loadCustomRoles(supabase, organisationId) : Promise.resolve([]),
    managesRoles
      ? loadAreaApprovalInputs(supabase, organisationId)
      : Promise.resolve({ waiting: [], members: [] }),
  ]);
  // Branch limits (slice 4.3c): owners and super admins only.
  const branchLimits = managesRoles
    ? await loadBranchLimits(supabase, organisationId)
    : { managers: [], sites: [] };
  const photos = await loadPeoplePhotos(supabase, organisationId, {
    membershipIds: team.members.map((m) => m.membershipId),
  });
  const isOwner = isOwnerKind(role);
  // The built-in roles, then (owners only) Owner (slice 1.13) and Super admin (CR.2), then the
  // company's own roles (CR.3).
  const grantable = roleOptions(access);
  const options: Option[] = [
    ...grantable
      .filter((o) => o.value !== "super_admin")
      .map((o) => ({ ...o, decidesLeave: decidesLeave([o.value], null) })),
    ...(isOwner ? [{ value: "owner", label: ROLE_LABELS.owner }] : []),
    ...grantable.filter((o) => o.value === "super_admin"),
    ...customRoles.map((r) => ({
      value: customRoleValue(r.id),
      label: r.name,
      hint: `Your company's role: ${customRolePackList(r.packs)}.`,
      decidesLeave: decidesLeave(r.packs, r.areas),
    })),
  ];
  const actor = { userId: session.user.id, access };
  const now = new Date();
  const ownerCount = team.members.filter((m) => isOwnerKind(m.role)).length;
  const ownerChanges: OwnerChangeView[] = pendingOwners.map((c) => ({
    ...c,
    ...(() => {
      const choices = ownerChangeChoices(actor, c);
      return { canDecide: choices.decide, canWithdraw: choices.withdraw };
    })(),
  }));

  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Team"
        description={say`${plural(team.members.length, "manager")} · ${plural(team.invites.length, "pending invite")} · {workers} sign in on their phones and are managed in People.`}
      />
      <InviteForm options={options} />

      <PendingOwnerChanges changes={ownerChanges} />

      <section aria-labelledby="team-managers" className="flex flex-col gap-3">
        <h2 id="team-managers" className="m-0 type-h3">
          Managers
        </h2>
        <ul className="m-0 flex list-none flex-col p-0">
          {team.members.map((m) => {
            const name = m.fullName?.trim() || m.email;
            let ownerActions: React.ReactNode = null;
            if (isOwner && isOwnerKind(m.role)) {
              ownerActions =
                m.userId === actor.userId ? (
                  <StepDownForm membershipId={m.membershipId} otherOwners={ownerCount - 1} />
                ) : (
                  <OtherOwnerForms membershipId={m.membershipId} name={name} />
                );
            } else if (isOwner && isTeamRole(m.role) && m.userId !== actor.userId) {
              ownerActions = (
                <MakeOwnerForm
                  membershipId={m.membershipId}
                  name={name}
                  needsApproval={needsSecondOwner("add", ownerCount)}
                />
              );
            }
            // Finance a super admin gave waits for an owner before payroll (3 Dec 2026).
            if (isOwner && m.payrollConfirmationNeeded) {
              ownerActions = (
                <>
                  <ConfirmPayrollForm member={m} />
                  {ownerActions}
                </>
              );
            }
            return (
              <MemberRow
                key={m.membershipId}
                member={m}
                photo={photos.members.get(m.membershipId)}
                actor={actor}
                options={options}
                leaveOwnersLeft={ownersLeftWithout(m.userId, approvals.members)}
                ownerActions={ownerActions}
              />
            );
          })}
        </ul>
      </section>

      {branchLimits.managers.length > 0 &&
      (branchLimits.sites.length > 0 || branchLimits.managers.some((m) => m.limited)) ? (
        <section aria-labelledby="team-branches" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 id="team-branches" className="m-0 type-h3">
              {say("{Branch} managers")}
            </h2>
            <p className="m-0 text-sm text-fg-muted">
              {say(
                "A limited operations manager sees {staff}, today, rota, hours and leave at their {branches}. Pay, invoices, bank details, settings, reports and Lira are closed to them.",
              )}
            </p>
          </div>
          {branchLimits.managers.map((m) => {
            const member = team.members.find((t) => t.membershipId === m.membershipId);
            if (!member || m.userId === session.user.id) return null;
            return (
              <BranchLimitForm
                key={m.membershipId}
                membershipId={m.membershipId}
                name={member.fullName?.trim() || member.email}
                limited={m.limited}
                siteIds={m.siteIds}
                sites={branchLimits.sites}
              />
            );
          })}
        </section>
      ) : null}

      <TwoStepTeam
        organisationId={organisationId}
        isOwner={isOwner}
        names={new Map(team.members.map((m) => [m.userId, m.fullName?.trim() || m.email]))}
      />

      {managesRoles ? (
        <section aria-labelledby="team-roles" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 id="team-roles" className="m-0 type-h3">
              Your roles
            </h2>
            <p className="m-0 text-sm text-fg-muted">
              {customRoles.length} of {CUSTOM_ROLE_CAP} roles in use. A role is a name, the areas of
              work it opens and the parts of the app it shows; everyone with it changes when you
              edit it.
              {isOwner ? "" : " Only an owner can add Admin, HR or Finance to a role."}
            </p>
          </div>
          {customRoles.length > 0 ? (
            <ul className="m-0 flex list-none flex-col p-0">
              {customRoles.map((r) => (
                <CustomRoleRowView
                  key={r.id}
                  role={r}
                  isOwner={isOwner}
                  awaitingConfirmation={team.members
                    .filter((m) => m.customRoleId === r.id && m.payrollConfirmationNeeded)
                    .map((m) => m.fullName ?? m.email)}
                  strandedIfHidden={{
                    people: approvalsLeftWithoutApprover(
                      r.id,
                      "people",
                      approvals.waiting,
                      approvals.members,
                    ),
                    leave: r.packs.some((p) => p === "admin" || p === "hr")
                      ? ownersLeftForLeave(r.id, approvals.members)
                      : null,
                    settings: approvalsLeftWithoutApprover(
                      r.id,
                      "settings",
                      approvals.waiting,
                      approvals.members,
                    ),
                  }}
                />
              ))}
            </ul>
          ) : null}
          <CreateCustomRoleForm isOwner={isOwner} count={customRoles.length} />
        </section>
      ) : null}

      <section aria-labelledby="team-invites" className="flex flex-col gap-3">
        <h2 id="team-invites" className="m-0 type-h3">
          Pending invites
        </h2>
        {team.invites.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">
            No invites waiting. Invite a manager above; the link works for 7 days.
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {team.invites.map((i) => (
              <InviteRow
                key={i.id}
                invite={i}
                expired={
                  inviteState(
                    { acceptedAt: null, revokedAt: null, expiresAt: i.expiresAt },
                    now,
                  ) === "expired"
                }
                canManage={canManageInvite(access, i.role)}
              />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={HREF}>
      <TeamSettings />
    </RouteGate>
  );
}
