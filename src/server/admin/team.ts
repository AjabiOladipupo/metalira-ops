import "server-only";

import { isAdminRole, type AdminRole } from "@/lib/admin/roles";
import { createServerSupabase } from "@/lib/supabase/server";

/**
 * Slice AP.1: the portal's reads, as the signed-in admin (the database checks the role and the
 * aal2 session in every one). Admins are Metalira staff, so their emails are shown to each other.
 */

export interface AdminRow {
  userId: string;
  email: string;
  fullName: string | null;
  role: AdminRole;
  addedAt: string;
  addedByEmail: string | null;
  isMe: boolean;
}

export interface AdminInviteRow {
  id: string;
  email: string;
  role: AdminRole;
  invitedByEmail: string | null;
  createdAt: string;
  issuedAt: string | null;
  expiresAt: string;
  sends: number;
  issueDue: boolean;
  live: boolean;
}

export interface AdminRequestRow {
  id: string;
  kind: "add" | "change_role" | "remove";
  targetUserId: string | null;
  targetEmail: string;
  role: AdminRole | null;
  roleNow: AdminRole | null;
  requestedByEmail: string | null;
  requestedAt: string;
  expiresAt: string;
  mine: boolean;
  canConfirm: boolean;
}

export interface AdminTeam {
  admins: AdminRow[];
  invites: AdminInviteRow[];
  requests: AdminRequestRow[];
}

function roleOrNull(value: unknown): AdminRole | null {
  return isAdminRole(value) ? value : null;
}

export async function loadAdminTeam(): Promise<AdminTeam> {
  const supabase = await createServerSupabase();
  const [admins, invites, requests] = await Promise.all([
    supabase.rpc("platform_admins_list"),
    supabase.rpc("platform_admin_invites_list"),
    supabase.rpc("platform_admin_requests_list"),
  ]);
  for (const r of [admins, invites, requests]) {
    if (r.error) throw new Error(`Could not load the admin team: ${r.error.code}`);
  }
  return {
    admins: (admins.data ?? []).flatMap((a) =>
      isAdminRole(a.role)
        ? [
            {
              userId: a.user_id,
              email: a.email,
              fullName: a.full_name,
              role: a.role,
              addedAt: a.added_at,
              addedByEmail: a.added_by_email,
              isMe: a.is_me,
            },
          ]
        : [],
    ),
    invites: (invites.data ?? []).flatMap((i) =>
      isAdminRole(i.role)
        ? [
            {
              id: i.id,
              email: i.email,
              role: i.role,
              invitedByEmail: i.invited_by_email,
              createdAt: i.created_at,
              issuedAt: i.issued_at,
              expiresAt: i.expires_at,
              sends: i.sends,
              issueDue: i.issue_due,
              live: i.live,
            },
          ]
        : [],
    ),
    requests: (requests.data ?? []).flatMap((r) =>
      r.kind === "add" || r.kind === "change_role" || r.kind === "remove"
        ? [
            {
              id: r.id,
              kind: r.kind,
              targetUserId: r.target_user_id,
              targetEmail: r.target_email,
              role: roleOrNull(r.role),
              roleNow: roleOrNull(r.role_now),
              requestedByEmail: r.requested_by_email,
              requestedAt: r.requested_at,
              expiresAt: r.expires_at,
              mine: r.mine,
              canConfirm: r.can_confirm,
            },
          ]
        : [],
    ),
  };
}

export interface AdminLogRow {
  id: number;
  actorEmail: string | null;
  action: string;
  target: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
  createdAt: string;
}

export const ADMIN_LOG_PAGE = 50;

/** One page of the platform log, newest first, before an id. */
export async function loadAdminLog(before: number | null): Promise<AdminLogRow[]> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_actions_list", {
    p_limit: ADMIN_LOG_PAGE,
    ...(before ? { p_before: before } : {}),
  });
  if (error) throw new Error(`Could not load the platform log: ${error.code}`);
  return (data ?? []).map((r) => ({
    id: r.id,
    actorEmail: r.actor_email,
    action: r.action,
    target: r.target,
    before: r.before,
    after: r.after,
    reason: r.reason,
    createdAt: r.created_at,
  }));
}

/** Slice AP.3: a ban waiting for a second admin. */
export interface BanRequestRow {
  id: string;
  organisationId: string;
  organisationName: string | null;
  reason: string;
  requestedByEmail: string | null;
  requestedAt: string;
  expiresAt: string;
  mine: boolean;
  canConfirm: boolean;
}

export async function loadBanRequests(): Promise<BanRequestRow[]> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_ban_requests_list", {});
  if (error) throw new Error(`Could not load the waiting bans: ${error.code}`);
  return (data ?? []).map((r) => ({
    id: r.id,
    organisationId: r.organisation_id,
    organisationName: r.organisation_name,
    reason: r.reason,
    requestedByEmail: r.requested_by_email,
    requestedAt: r.requested_at,
    expiresAt: r.expires_at,
    mine: r.mine,
    canConfirm: r.can_confirm,
  }));
}
