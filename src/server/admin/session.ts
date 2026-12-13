import "server-only";

import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";

import { adminCan, isAdminRole, type AdminCapability, type AdminRole } from "@/lib/admin/roles";
import { getSupabasePublicEnv } from "@/lib/supabase/env";
import { createServerSupabase } from "@/lib/supabase/server";

import { ADMIN_PATHS } from "./paths";

/**
 * Slice AP.1: who is looking at the admin portal. Checked on every request (the portal layout,
 * each page and each action) next to the database, which checks again in every function
 * (private.platform_admin_role: active row, trusted session, password plus TOTP at aal2).
 */

export interface AdminSession {
  userId: string;
  email: string;
  role: AdminRole;
}

export type AdminState =
  | { kind: "signed_out" }
  | { kind: "not_admin"; userId: string }
  /** An admin signed in some other way than a password (an email link): sign in again. */
  | { kind: "needs_password"; userId: string }
  /** An admin whose session hasn't had a TOTP code yet (aal1), or isn't a password sign-in. */
  | { kind: "needs_code"; userId: string; role: AdminRole; hasFactor: boolean }
  | { kind: "admin"; session: AdminSession };

function configured(): boolean {
  try {
    getSupabasePublicEnv();
    return true;
  } catch {
    return false;
  }
}

function passwordInAmr(amr: unknown): boolean {
  return (
    Array.isArray(amr) &&
    amr.some(
      (e) =>
        typeof e === "object" && e !== null && (e as { method?: unknown }).method === "password",
    )
  );
}

/** True when the user has a verified TOTP factor. */
export async function hasVerifiedTotp(
  supabase: Awaited<ReturnType<typeof createServerSupabase>>,
): Promise<boolean> {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error) return false;
  return (data?.totp ?? []).some((f) => f.status === "verified");
}

/** The admin state for this request, read once per request. */
export const loadAdminState = cache(async (): Promise<AdminState> => {
  await connection();
  if (!configured()) return { kind: "signed_out" };
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.auth.getClaims();
  const claims = data?.claims as
    { sub?: unknown; email?: unknown; aal?: unknown; amr?: unknown } | undefined;
  if (error || !claims || typeof claims.sub !== "string") return { kind: "signed_out" };
  const userId = claims.sub;

  // The database reads the session's own row (revoked sessions count for nothing, 9.0).
  const me = await supabase.rpc("platform_admin_me");
  const role = me.error ? null : me.data;
  if (!isAdminRole(role)) return { kind: "not_admin", userId };

  if (!passwordInAmr(claims.amr)) return { kind: "needs_password", userId };
  if (claims.aal !== "aal2") {
    return { kind: "needs_code", userId, role, hasFactor: await hasVerifiedTotp(supabase) };
  }
  return {
    kind: "admin",
    session: { userId, email: typeof claims.email === "string" ? claims.email : "", role },
  };
});

/**
 * The signed-in admin, or a redirect: to sign-in when signed out or not an admin, to the code
 * step when the session isn't at aal2, and to the portal's home when the role can't do this.
 */
export async function requireAdmin(capability: AdminCapability = "read"): Promise<AdminSession> {
  const state = await loadAdminState();
  if (
    state.kind === "signed_out" ||
    state.kind === "not_admin" ||
    state.kind === "needs_password"
  ) {
    redirect(ADMIN_PATHS.signIn);
  }
  if (state.kind === "needs_code") {
    redirect(state.hasFactor ? ADMIN_PATHS.verify : ADMIN_PATHS.enroll);
  }
  if (!adminCan(state.session.role, capability)) redirect(ADMIN_PATHS.home);
  return state.session;
}
