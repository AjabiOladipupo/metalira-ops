import "server-only";

import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Slice 4.3b: a manager limited to branches gets no email from the company, since any message could
 * name someone or something outside their branches. Closed by default: only the messages about
 * their own sign-in and account (ACCOUNT_EMAILS, by the `type` tag) reach them.
 */
const ACCOUNT_EMAILS = [
  /^two_step_/,
  /^sign_in_(locked|paused)$/,
  /^google_linked$/,
  /^team_(role_changed|removed)$/,
];

export function isAccountEmail(type: string | undefined): boolean {
  return type !== undefined && ACCOUNT_EMAILS.some((pattern) => pattern.test(type));
}

/**
 * Whether this address belongs to a limited manager: of the company given, or of any company when
 * the sender isn't one company's. Without a database, nobody is limited.
 */
export async function emailClosedTo(address: string, organisationId?: string): Promise<boolean> {
  let admin;
  try {
    admin = createAdminSupabase();
  } catch {
    return false;
  }
  const { data, error } = await admin.rpc("email_closed_to", {
    p_email: address,
    ...(organisationId ? { p_organisation_id: organisationId } : {}),
  });
  // The app can deploy before the migration: without the function nobody can be limited yet.
  if (error?.code === "PGRST202") return false;
  if (error) throw new Error(`Could not check the recipient: ${error.message}`);
  return data === true;
}
