import Link from "next/link";

import { soloBannerText } from "@/lib/company-bank";
import { createServerSupabase } from "@/lib/supabase/server";

/**
 * FP.3: while a bank account change made alone is on hold (7 days), invoice screens and Settings
 * show where clients will be asked to pay, and how to stop it. Read under RLS: owner, admin and
 * finance see it (the people who can act on it); other roles read no rows and see nothing.
 * Server component; call it inside the page's Suspense boundary.
 */
export async function SoloBankChangeBanner({ organisationId }: { organisationId: string }) {
  const supabase = await createServerSupabase();
  const { data } = await supabase
    .from("organisation_bank_accounts")
    .select("bank_account_last4, applies_after")
    .eq("organisation_id", organisationId)
    .eq("status", "approved")
    .eq("solo_change", true)
    .gt("applies_after", new Date().toISOString())
    .maybeSingle();
  if (!data?.applies_after) return null;
  return (
    <p
      role="status"
      data-testid="solo-bank-banner"
      className="m-0 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm"
    >
      {soloBannerText(data.bank_account_last4, data.applies_after)} Not you?{" "}
      <Link href="/app/settings/bank-account#waiting" className="font-medium underline">
        Cancel the change
      </Link>
      .
    </p>
  );
}
