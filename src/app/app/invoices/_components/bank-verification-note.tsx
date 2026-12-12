import Link from "next/link";

import { formatDate, lagosToday } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadVerifications } from "@/server/billing/bank-verification";
import { loadBankVerificationRequiredFrom } from "@/server/billing/bank-verification-config";

/**
 * Slice 9.5: on a draft invoice, a note when the account in use isn't verified: what the invoice
 * will print about it once posted (the "doesn't check bank details" line, or, from the date
 * verification is required, no account at all). Read under the viewer's own RLS: roles that don't
 * read the account or the verification see nothing. Server component.
 */
export async function BankVerificationNote({ organisationId }: { organisationId: string }) {
  const supabase = await createServerSupabase();
  const now = new Date();
  const { data, error } = await supabase.rpc("org_bank_account_as_of", {
    p_organisation_id: organisationId,
    p_at: now.toISOString(),
  });
  const account = error ? undefined : data?.[0];
  if (!account) return null;
  let verified = false;
  try {
    const states = await loadVerifications(supabase, organisationId, now);
    verified = states.get(account.id)?.latest?.status === "verified";
  } catch {
    return null;
  }
  if (verified) return null;
  const requiredFrom = await loadBankVerificationRequiredFrom(supabase);
  const withheld = requiredFrom !== null && lagosToday(now) >= requiredFrom;
  return (
    <p
      role="status"
      data-testid="bank-verification-note"
      className="m-0 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm"
    >
      {withheld
        ? "Your bank account isn't verified, so this invoice won't show it: it asks the client to contact you for the account."
        : requiredFrom
          ? `Your bank account isn't verified. From ${formatDate(requiredFrom)}, invoices won't show an account that isn't verified.`
          : "Your bank account isn't verified yet. Invoices say Metalira doesn't check bank details until you verify it."}{" "}
      <Link href="/app/settings/bank-account/verification" className="font-medium underline">
        Verify the account
      </Link>
      .
    </p>
  );
}
