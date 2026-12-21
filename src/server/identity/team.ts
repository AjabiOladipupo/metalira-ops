import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { isRole, ROLE_LABELS, type Role } from "@/lib/roles";
import {
  customRoleIdOf,
  grantRefusal,
  inviteRefusal,
  isTeamRole,
  TEAM_MANAGERS,
  TEAM_REFUSAL_MESSAGES,
  TEAM_ROLES,
  type TeamRole,
} from "@/lib/team";
import { OWNER_DB_MESSAGES } from "@/lib/owners";
import { refusalText } from "@/lib/refusals";
import type { Database } from "@/types/db";

import { MutationError, type MutationSpec } from "./mutate";

/**
 * Settings → Team (slice 1.12), server side: the managers and pending invites of the active
 * company, and the changes owners and admins make there. Each change is one SQL function
 * (public.create_membership_invite, resend_membership_invite, revoke_membership_invite,
 * change_member_role, remove_member) called with the user's own client through mutate(), so
 * the database checks the role and the team rules again and its triggers write the audit rows
 * (who, what, before, after) in the same transaction.
 *
 * Raw invite tokens exist only in the return value of create and resend: the caller emails the
 * link (or, when email is not set up, shows it once to the inviter). Addresses are never logged.
 */

type Client = SupabaseClient<Database>;

export interface TeamMember {
  membershipId: string;
  userId: string;
  role: Role;
  /** A custom role's id and name (CR.3); null for the built-in roles. */
  customRoleId: string | null;
  /** How the role reads: the custom role's name, or the built-in label. */
  roleLabel: string;
  /** The packs they hold (CR.1). */
  packs: Role[];
  fullName: string | null;
  email: string;
  joinedAt: string;
  /**
   * HR or Finance a super admin gave, waiting for an owner to confirm it before this person can
   * approve payroll or bank changes (owner decisions, 3 Dec 2026).
   */
  payrollConfirmationNeeded: boolean;
}

export interface PendingInvite {
  id: string;
  email: string;
  role: Role;
  customRoleId: string | null;
  /** The custom role's name, or the built-in label. */
  roleLabel: string;
  sentAt: string;
  expiresAt: string;
  invitedBy: string | null;
}

export interface Team {
  members: TeamMember[];
  invites: PendingInvite[];
}

/** The company's managers (owner first, then by join date) and its pending invites. */
export async function loadTeam(supabase: Client, organisationId: string): Promise<Team> {
  const [members, invites, unconfirmed] = await Promise.all([
    supabase.rpc("team_members", { p_organisation_id: organisationId }),
    supabase
      .from("membership_invites")
      .select("id, email, role, custom_role_id, sent_at, expires_at, created_by")
      .eq("organisation_id", organisationId)
      .is("accepted_at", null)
      .is("revoked_at", null)
      .order("sent_at", { ascending: false })
      .limit(500),
    // HR or Finance a super admin gave that no owner has confirmed yet (owners and super admins
    // hold these packs too, but never need them confirmed).
    supabase
      .from("memberships")
      .select("id")
      .eq("organisation_id", organisationId)
      .overlaps("packs", ["hr", "finance"])
      .not("packs", "ov", "{owner,super_admin}")
      .is("payroll_approver_confirmed_at", null)
      .limit(500),
  ]);
  if (members.error) throw new Error(`Could not load the team: ${members.error.code}`);
  if (invites.error) throw new Error(`Could not load the invites: ${invites.error.code}`);
  if (unconfirmed.error) {
    throw new Error(`Could not load the access confirmations: ${unconfirmed.error.code}`);
  }
  const waiting = new Set((unconfirmed.data ?? []).map((m) => m.id));

  // Custom role names for pending invites (CR.3), read under RLS.
  const inviteRoleIds = [
    ...new Set((invites.data ?? []).flatMap((i) => (i.custom_role_id ? [i.custom_role_id] : []))),
  ];
  const roleNames = new Map<string, string>();
  if (inviteRoleIds.length > 0) {
    const { data } = await supabase.from("custom_roles").select("id, name").in("id", inviteRoleIds);
    for (const r of data ?? []) roleNames.set(r.id, r.name);
  }

  const inviterIds = [
    ...new Set((invites.data ?? []).flatMap((i) => (i.created_by ? [i.created_by] : []))),
  ];
  const names = new Map<string, string | null>();
  if (inviterIds.length > 0) {
    const { data } = await supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", inviterIds);
    for (const p of data ?? []) names.set(p.user_id, p.full_name);
  }

  const rank = (role: Role) => (role === "owner" ? 0 : 1);
  return {
    members: (members.data ?? [])
      .flatMap((m): TeamMember[] =>
        isRole(m.role)
          ? [
              {
                membershipId: m.membership_id,
                userId: m.user_id,
                role: m.role,
                customRoleId: m.custom_role_id,
                roleLabel: m.role_name ?? ROLE_LABELS[m.role],
                packs: (m.packs ?? []).filter(isRole),
                fullName: m.full_name,
                email: m.email,
                joinedAt: m.joined_at,
                payrollConfirmationNeeded: waiting.has(m.membership_id),
              },
            ]
          : [],
      )
      .sort((a, b) => rank(a.role) - rank(b.role) || a.joinedAt.localeCompare(b.joinedAt)),
    invites: (invites.data ?? []).flatMap((i): PendingInvite[] =>
      isRole(i.role)
        ? [
            {
              id: i.id,
              email: i.email,
              role: i.role,
              customRoleId: i.custom_role_id,
              roleLabel:
                (i.custom_role_id ? roleNames.get(i.custom_role_id) : undefined) ??
                ROLE_LABELS[i.role],
              sentAt: i.sent_at,
              expiresAt: i.expires_at,
              invitedBy: i.created_by ? (names.get(i.created_by) ?? null) : null,
            },
          ]
        : [],
    ),
  };
}

// ---------------------------------------------------------------------------
// Refusals from the database, in plain English
// ---------------------------------------------------------------------------

const DB_MESSAGES: Record<string, { code: "invalid" | "forbidden"; message: string }> = {
  MLTM1: { code: "invalid", message: "This person is already a member of your company." },
  MLTM2: { code: "invalid", message: "This address can't be invited as a manager." },
  MLTM3: { code: "invalid", message: "This invite has already been used." },
  MLTM4: { code: "invalid", message: "This invite has expired. Send a new one." },
  MLTM5: { code: "invalid", message: "This invite was cancelled." },
  MLTM6: { code: "forbidden", message: TEAM_REFUSAL_MESSAGES.own_membership },
  MLTM7: { code: "forbidden", message: TEAM_REFUSAL_MESSAGES.owner_protected },
  MLTM8: { code: "forbidden", message: TEAM_REFUSAL_MESSAGES.not_a_manager },
  MLTM9: {
    code: "invalid",
    message:
      "Your company has sent the most invites allowed in 24 hours. Try again tomorrow, or ask the people already invited to use their links.",
  },
  // Two invites for one address at the same moment: the other one won.
  "23505": {
    code: "invalid",
    message: "An invite for this address was just sent. Refresh the page to see it.",
  },
  P0002: {
    code: "invalid",
    message: "That is no longer on your team page. Refresh and try again.",
  },
  MLCR7: {
    code: "invalid",
    message: "This person has no HR or Finance access waiting for an owner. Refresh the page.",
  },
  // A custom role archived since the page loaded (CR.3).
  MLCR9: { code: "invalid", message: "That role is archived. Choose another." },
  // A role change or removal that would leave a payroll run with no approver or releaser (CR.3).
  MLCU5: {
    code: "invalid",
    message:
      "A payroll run in review or waiting for release would have no one left to approve or release it but the people who prepared it. Approve, release or return it first, or keep Finance with someone else.",
  },
};

/** Turns a refusal from one of the team functions into a MutationError the form can show. */
export function teamDbError(error: PostgrestError, what: string): MutationError {
  const known = DB_MESSAGES[error.code];
  if (known) return new MutationError(known.code, known.message);
  const owner = OWNER_DB_MESSAGES[error.code];
  if (owner) return new MutationError("invalid", owner);
  if (error.code === "42501") {
    return new MutationError(
      "forbidden",
      /only an owner can/i.test(error.message)
        ? TEAM_REFUSAL_MESSAGES.owner_only
        : TEAM_REFUSAL_MESSAGES.not_allowed,
    );
  }
  if (error.code === "22023") {
    const text = error.message.trim();
    return new MutationError("invalid", `${text.charAt(0).toUpperCase()}${text.slice(1)}.`);
  }
  // Slice 11.0: any other refusal of ours says why in the central map (src/lib/refusals.ts).
  const plain = refusalText(error.code);
  if (plain) return new MutationError("invalid", plain);
  return new MutationError("failed", `${what} failed (${error.code}).`);
}

// ---------------------------------------------------------------------------
// Specs (run through mutate())
// ---------------------------------------------------------------------------

const ROLE_ERROR =
  "Choose admin, HR, finance, operations manager, line manager or one of your roles.";

/**
 * A role picker value: a built-in team role, or `custom:<id>` for one of the company's own roles
 * (CR.3). The database checks the custom role is the company's and not archived.
 */
const teamRole = z
  .string(ROLE_ERROR)
  .trim()
  .transform((value, ctx): { role: TeamRole | "custom"; customRoleId: string | null } => {
    const customRoleId = customRoleIdOf(value);
    if (customRoleId) return { role: "custom", customRoleId };
    if (isTeamRole(value)) return { role: value, customRoleId: null };
    ctx.addIssue({ code: "custom", message: ROLE_ERROR });
    return z.NEVER;
  });

// Kept for the type of the built-in roles' enum (owner changes use it).
void TEAM_ROLES;

export const inviteSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, "Enter their work email.")
    .max(320, "Email address must be 320 characters or fewer.")
    .pipe(z.email("Enter a valid email address.")),
  role: teamRole,
});

export interface IssuedInvite {
  inviteId: string;
  token: string;
  email: string;
  /** A manager role, owner for an owner invite (slice 1.13), or custom (CR.3). */
  role: TeamRole | "owner" | "custom";
  /** How the role reads in the email: the custom role's name, or the built-in label. */
  roleLabel: string;
  /** A custom role's packs, for the note on HR and Finance (CR.3). */
  customPacks: Role[];
  expiresAt: Date;
}

/** Creates (or replaces) the pending invite for an address. The token exists only in the result. */
export const inviteSpec: MutationSpec<typeof inviteSchema, IssuedInvite> = {
  area: "settings",
  schema: inviteSchema,
  roles: TEAM_MANAGERS,
  run: async ({ supabase, organisationId, role, access, data }) => {
    const refusal = inviteRefusal(access ?? role, data.role.role);
    if (refusal) throw new MutationError("forbidden", TEAM_REFUSAL_MESSAGES[refusal]);

    const { data: token, error } = await supabase.rpc("create_membership_invite", {
      p_organisation_id: organisationId,
      p_email: data.email,
      p_role: data.role.role,
      ...(data.role.customRoleId ? { p_custom_role_id: data.role.customRoleId } : {}),
    });
    if (error) throw teamDbError(error, "create_membership_invite");

    const { data: row, error: readError } = await supabase
      .from("membership_invites")
      .select("id, expires_at")
      .eq("organisation_id", organisationId)
      .eq("email", data.email)
      .is("accepted_at", null)
      .is("revoked_at", null)
      .single();
    if (readError) throw new Error(`Could not read the new invite: ${readError.code}`);
    const custom = await customRoleFacts(supabase, data.role.customRoleId);
    return {
      inviteId: row.id,
      token,
      email: data.email,
      role: data.role.role,
      roleLabel: custom?.name ?? roleLabel(data.role.role),
      customPacks: custom?.packs ?? [],
      expiresAt: new Date(row.expires_at),
    };
  },
};

export const inviteIdSchema = z.object({ inviteId: z.uuid("Choose an invite.") });

/** A new link for a pending or expired invite (7 more days); the old link stops working. */
export const resendSpec: MutationSpec<typeof inviteIdSchema, IssuedInvite> = {
  area: "settings",
  schema: inviteIdSchema,
  roles: TEAM_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: rows, error } = await supabase.rpc("resend_membership_invite", {
      p_organisation_id: organisationId,
      p_invite_id: data.inviteId,
    });
    if (error) throw teamDbError(error, "resend_membership_invite");
    const row = rows?.[0];
    const kind = row?.invite_role;
    if (!row || !kind || !(isTeamRole(kind) || kind === "owner" || kind === "custom")) {
      throw new Error("resend returned no invite");
    }
    const { data: invite } = await supabase
      .from("membership_invites")
      .select("custom_role_id")
      .eq("organisation_id", organisationId)
      .eq("id", data.inviteId)
      .maybeSingle();
    const custom = await customRoleFacts(supabase, invite?.custom_role_id ?? null);
    return {
      inviteId: data.inviteId,
      token: row.token,
      email: row.invite_email,
      role: kind,
      roleLabel: custom?.name ?? roleLabel(kind),
      customPacks: custom?.packs ?? [],
      expiresAt: new Date(row.invite_expires_at),
    };
  },
};

/** Cancels a pending invite. */
export const cancelSpec: MutationSpec<typeof inviteIdSchema, { inviteId: string }> = {
  area: "settings",
  schema: inviteIdSchema,
  roles: TEAM_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("revoke_membership_invite", {
      p_organisation_id: organisationId,
      p_invite_id: data.inviteId,
    });
    if (error) throw teamDbError(error, "revoke_membership_invite");
    return { inviteId: data.inviteId };
  },
};

export interface ChangedMember {
  membershipId: string;
  userId: string;
  email: string;
  name: string | null;
  oldRole: Role;
  newRole: Role | null;
  /** How the old and new roles read (a custom role's name, CR.3). */
  oldRoleLabel: string;
  newRoleLabel: string | null;
}

export const changeRoleSchema = z.object({
  membershipId: z.uuid("Choose a member."),
  role: teamRole,
});

/** Gives a manager another manager role. */
export const changeRoleSpec: MutationSpec<typeof changeRoleSchema, ChangedMember> = {
  area: "settings",
  schema: changeRoleSchema,
  roles: TEAM_MANAGERS,
  run: async ({ supabase, organisationId, role, access, data }) => {
    // The database checks the target's level too (private.team_target); this explains the
    // refusal for the new role first.
    const refusal = grantRefusal(access ?? role, data.role.role);
    if (refusal) throw new MutationError("forbidden", TEAM_REFUSAL_MESSAGES[refusal]);
    // The old role's name, read before the change (CR.3).
    const { data: before } = await supabase
      .from("memberships")
      .select("custom_role_id")
      .eq("organisation_id", organisationId)
      .eq("id", data.membershipId)
      .maybeSingle();
    const { data: rows, error } = await supabase.rpc("change_member_role", {
      p_organisation_id: organisationId,
      p_membership_id: data.membershipId,
      p_role: data.role.role,
      ...(data.role.customRoleId ? { p_custom_role_id: data.role.customRoleId } : {}),
    });
    if (error) throw teamDbError(error, "change_member_role");
    const row = rows?.[0];
    if (!row || !isRole(row.old_role) || !isRole(row.new_role)) {
      throw new Error("change_member_role returned no member");
    }
    const [oldCustom, newCustom] = await Promise.all([
      customRoleFacts(supabase, before?.custom_role_id ?? null),
      customRoleFacts(supabase, data.role.customRoleId),
    ]);
    return {
      membershipId: data.membershipId,
      userId: row.member_user_id,
      email: row.member_email,
      name: row.member_name,
      oldRole: row.old_role,
      newRole: row.new_role,
      oldRoleLabel: oldCustom?.name ?? roleLabel(row.old_role),
      newRoleLabel: newCustom?.name ?? roleLabel(row.new_role),
    };
  },
};

export const memberIdSchema = z.object({ membershipId: z.uuid("Choose a member.") });

/** Removes a manager from the company. */
export const removeSpec: MutationSpec<typeof memberIdSchema, ChangedMember> = {
  area: "settings",
  schema: memberIdSchema,
  roles: TEAM_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: rows, error } = await supabase.rpc("remove_member", {
      p_organisation_id: organisationId,
      p_membership_id: data.membershipId,
    });
    if (error) throw teamDbError(error, "remove_member");
    const row = rows?.[0];
    if (!row || !isRole(row.old_role)) throw new Error("remove_member returned no member");
    return {
      membershipId: data.membershipId,
      userId: row.member_user_id,
      email: row.member_email,
      name: row.member_name,
      oldRole: row.old_role,
      newRole: null,
      oldRoleLabel: roleLabel(row.old_role),
      newRoleLabel: null,
    };
  },
};

export interface ConfirmedApprover {
  membershipId: string;
  confirmedAt: string;
}

/**
 * An owner confirms HR or Finance a super admin gave, so that person can approve payroll
 * (Finance) and bank changes at once (owner decision, 3 Dec 2026). Owners only; the database checks it again and its
 * memberships trigger writes the audit row.
 */
export const confirmPayrollApproverSpec: MutationSpec<typeof memberIdSchema, ConfirmedApprover> = {
  area: "settings",
  schema: memberIdSchema,
  roles: ["owner"],
  run: async ({ supabase, organisationId, data }) => {
    const { data: confirmedAt, error } = await supabase.rpc("confirm_payroll_approver", {
      p_organisation_id: organisationId,
      p_membership_id: data.membershipId,
    });
    if (error) throw teamDbError(error, "confirm_payroll_approver");
    if (!confirmedAt) throw new Error("confirm_payroll_approver returned nothing");
    return { membershipId: data.membershipId, confirmedAt };
  },
};

export function roleLabel(role: Role): string {
  return ROLE_LABELS[role];
}

/** A custom role's name and packs, read under RLS (CR.3); null for none or one not found. */
async function customRoleFacts(
  supabase: Client,
  customRoleId: string | null,
): Promise<{ name: string; packs: Role[] } | null> {
  if (!customRoleId) return null;
  const { data } = await supabase
    .from("custom_roles")
    .select("name, packs")
    .eq("id", customRoleId)
    .maybeSingle();
  return data ? { name: data.name, packs: (data.packs ?? []).filter(isRole) } : null;
}
