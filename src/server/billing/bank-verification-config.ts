import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/db";

/**
 * Slice 9.5 (review fixes M5 and L5): the date from which an invoice posted while the company's
 * bank account isn't verified prints "Bank details not yet verified. Contact <company> for the
 * account to pay into." in place of the account. A database setting
 * (`private.settings` key `bank_verification_required_from`, set in the SQL editor with
 * `select private.set_bank_verification_required_from('2027-01-15');`), read by post_invoice under
 * its lock and stored on each invoice, so a posted invoice never changes when the date does.
 * Null (the default): every invoice keeps the account with "Metalira Ops doesn't check bank
 * details", and the screens warn. A stored value that isn't a date counts as unset, with a database
 * warning. This read is for the screens' wording only; a failed read shows no date.
 */
export async function loadBankVerificationRequiredFrom(
  supabase: SupabaseClient<Database>,
): Promise<string | null> {
  const { data, error } = await supabase.rpc("bank_verification_required_from");
  if (error) {
    console.error("billing.verification_required_from_failed:", error.code);
    return null;
  }
  return typeof data === "string" && /^\d{4}-\d{2}-\d{2}$/.test(data) ? data : null;
}
