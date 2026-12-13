import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

/**
 * Slice AP.3: is the signed-in login in a company Metalira banned? Asked right after a sign-in,
 * whatever the session's trust (the database never trusts such a session: private.session_trusted).
 * Fails closed: a read error counts as blocked, and the person can sign in again a moment later.
 */
export async function loginBlocked(supabase: SupabaseClient<Database>): Promise<boolean> {
  const { data, error } = await supabase.rpc("my_login_blocked");
  if (error) return true;
  return data === true;
}

/** The same for a login by id, with the secret key (the worker app's PIN sign-in). */
export async function loginBlockedById(userId: string): Promise<boolean> {
  const { data, error } = await createAdminSupabase().rpc("platform_login_blocked", {
    p_user_id: userId,
  });
  if (error) return true;
  return data === true;
}
